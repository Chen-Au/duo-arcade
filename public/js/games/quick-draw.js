// 闪电拔枪 QUICK DRAW — 客户端渲染器
// 霓虹西部午夜 · 双人拔枪反应对决（最佳 5 回合，先到 3 胜）
// 只操作 ctx.stage 内部；状态全部以服务器快照/事件为准，本地只做表现与乐观反馈（不参与判定）。
import { audio } from '../audio.js';

const TAU = Math.PI * 2;

const C = {
  ink: '#07060f',
  ink2: '#0b0716',
  cream: '#fff4e6',
  amber: '#ffb547',
  amberHot: '#ffd27a',
  red: '#ff5a3c',
  redHot: '#ff8a6b',
  green: '#9dff5c',
  greenHot: '#e6ffc0',
  greenDeep: '#3ddb57',
  pink: '#ff5c8a',
  cyan: '#3ee6ff',
};
const P_COLORS = ['#ff5c8a', '#3ee6ff'];
const P_RGB = [
  [255, 92, 138],
  [62, 230, 255],
];
const P_PAN = [-0.55, 0.55];
const FONT =
  '"Bahnschrift", "Arial Black", "Impact", "Microsoft YaHei UI", "Microsoft YaHei", "PingFang SC", "Noto Sans SC", sans-serif';

// Season 2「深水对决」常量与文案
const S2_BOUNTY_NAMES = { clean: '零失误', ice: '闪电快手', bounty: '赏金猎人', iron: '铁壁' };
const S2_GOAL_LINE = '赏金目标 · 零失误 / 闪电<300ms / 赏金局 / 铁壁';
const S2_MODE_RETRY_MS = 460;
const S2_MODE_MAX_TRIES = 5;

/* ----------------------------- 小工具 ----------------------------- */
const clamp = (v, a = 0, b = 1) => (v < a ? a : v > b ? b : v);
const lerp = (a, b, t) => a + (b - a) * t;
const invLerp = (a, b, v) => (b === a ? 0 : clamp((v - a) / (b - a)));
const easeOutCubic = (t) => 1 - Math.pow(1 - clamp(t), 3);
const easeInCubic = (t) => {
  const x = clamp(t);
  return x * x * x;
};
const easeOutBack = (t) => {
  const x = clamp(t) - 1;
  const c1 = 1.70158;
  const c3 = c1 + 1;
  return 1 + c3 * x * x * x + c1 * x * x;
};
const smoothPulse = (t, speed = 1, phase = 0) => 0.5 + 0.5 * Math.sin(t * speed + phase);
const rgba = (rgbArr, a = 1) => `rgba(${rgbArr[0]},${rgbArr[1]},${rgbArr[2]},${a})`;
const hash = (n) => {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
};
function makeRng(seed) {
  let s = (seed >>> 0) || 1;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}
const fmtMs = (v) => (v == null || !Number.isFinite(Number(v)) ? '—' : `${Math.round(Number(v))}ms`);
function rr(g, x, y, w, h, r) {
  const rad = Math.min(r, Math.abs(w) / 2, Math.abs(h) / 2);
  g.beginPath();
  g.moveTo(x + rad, y);
  g.lineTo(x + w - rad, y);
  g.quadraticCurveTo(x + w, y, x + w, y + rad);
  g.lineTo(x + w, y + h - rad);
  g.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
  g.lineTo(x + rad, y + h);
  g.quadraticCurveTo(x, y + h, x, y + h - rad);
  g.lineTo(x, y + rad);
  g.quadraticCurveTo(x, y, x + rad, y);
  g.closePath();
}
function starPath(g, cx, cy, spikes, outer, inner, rot = 0) {
  g.beginPath();
  for (let i = 0; i < spikes * 2; i += 1) {
    const r = i % 2 === 0 ? outer : inner;
    const a = rot - Math.PI / 2 + (i * Math.PI) / spikes;
    const x = cx + Math.cos(a) * r;
    const y = cy + Math.sin(a) * r;
    if (i === 0) g.moveTo(x, y);
    else g.lineTo(x, y);
  }
  g.closePath();
}
function star4(g, cx, cy, r, rot = 0) {
  starPath(g, cx, cy, 4, r, r * 0.28, rot);
}

export default {
  id: 'quick-draw',

  async create(ctx) {
    const stage = ctx && ctx.stage;
    if (!stage || typeof stage.appendChild !== 'function') {
      throw new Error('quick-draw: ctx.stage is required');
    }
    const mySlot = ctx.mySlot === 1 ? 1 : 0;
    const rawPlayers = Array.isArray(ctx.players) ? ctx.players : [];
    const names = [0, 1].map((slot) => {
      const p = rawPlayers.find((x) => x && Number(x.slot) === slot);
      const n = p && typeof p.name === 'string' ? p.name.trim().slice(0, 16) : '';
      return n || (slot === 0 ? '玩家 1' : '玩家 2');
    });
    const shortName = (slot) => {
      const n = names[slot] || '';
      return n.length > 8 ? `${Array.from(n).slice(0, 7).join('')}…` : n;
    };

    /* =====================================================================
     * 0. 全局状态（全部表现层；权威结果来自服务器）
     * ===================================================================== */
    const S = {
      w: 0,
      h: 0,
      dpr: 1,
      // 服务器同步
      phase: 'boot',
      round: 1,
      replay: 0,
      scores: [0, 0],
      decider: false,
      winsToWin: 3,
      maxRounds: 5,
      phaseStart: 0,
      phaseT: 0,
      phaseDur: 0,
      snapAt: 0,
      last: null,
      // 当前回合结果演出
      result: null,
      resultAt: 0,
      cine: null,
      // 整场结束
      over: null,
      overAt: 0,
      overTriggered: false,
      // 演出状态
      seenFeints: new Set(),
      feints: [],
      feintSign: null,
      pose: ['idle', 'idle'],
      hatOff: [false, false],
      hatFly: null,
      fireFx: [null, null],
      misfireFx: null,
      hit: null,
      attempt: { sent: false, fired: [null, null], misfire: null, taps: 0, shieldLocalUsed: false },
      // Season 2「深水对决」状态（服务端 handshake：mode:'s2'）
      s2: false,
      modeRequested: false,
      modeReqAt: 0,
      modeTries: 0,
      totalRounds: 5,
      winPoints: 3,
      rule: null,
      rules: null,
      focus: [0, 0],
      steady: [false, false],
      focusMax: 3,
      focusCost: 2,
      bounties: { p1: [], p2: [] },
      hudFocus: [-1, -1],
      hudSteady: [false, false],
      focusPressAt: -1e9,
      focusQueued: false,
      cues: [],
      parts: [],
      motes: [],
      stars: [],
      heartNext: 0,
      heartPulse: 0,
      cam: { zoom: 1, fx: 0, fy: 0, shake: 0, sx: 0, sy: 0 },
      flash: null,
      goStart: 0,
      pipNew: [false, false],
      hudScores: [-1, -1],
      // 循环
      reduced: false,
      destroyed: false,
      raf: 0,
      lastFrame: 0,
      visible: true,
      frameNo: 0,
    };

    /* =====================================================================
     * 1. DOM（HUD 用 DOM 保证清晰/可读；场景与大字用 Canvas）
     * ===================================================================== */
    const root = document.createElement('div');
    root.className = 'qd';
    root.dataset.phase = 'boot';
    root.dataset.mine = String(mySlot);
    root.innerHTML = `
      <canvas class="qd__canvas" aria-hidden="true"></canvas>
      <div class="qd__crt" aria-hidden="true"></div>
      <div class="qd__hud">
        <div class="qd__side qd__side--p1">
          <div class="qd__you" data-you="0" hidden>YOU · 你</div>
          <div class="qd__card" data-card="0">
            <div class="qd__namerow"><span class="qd__slot">P1</span><span class="qd__name" data-name="0"></span></div>
            <div class="qd__scorerow"><div class="qd__pips" data-pips="0" role="img"></div><b class="qd__pts" data-pts="0" hidden>0</b></div>
            <div class="qd__res" data-res="0" hidden><span class="qd__focus" data-focus="0" role="img" aria-label="专注"><i></i><i></i><i></i></span><span class="qd__steady" data-steady="0" hidden>稳手</span></div>
            <div class="qd__last" data-last="0">上回合 · —</div>
          </div>
        </div>
        <div class="qd__center">
          <div class="qd__round"><span>ROUND</span><b data-round>1</b><em>/ <span data-max>5</span></em></div>
          <div class="qd__tag" data-tag>先赢 3 回合</div>
          <div class="qd__meta" data-meta hidden></div>
        </div>
        <div class="qd__side qd__side--p2">
          <div class="qd__you" data-you="1" hidden>YOU · 你</div>
          <div class="qd__card" data-card="1">
            <div class="qd__namerow"><span class="qd__slot">P2</span><span class="qd__name" data-name="1"></span></div>
            <div class="qd__scorerow"><div class="qd__pips" data-pips="1" role="img"></div><b class="qd__pts" data-pts="1" hidden>0</b></div>
            <div class="qd__res" data-res="1" hidden><span class="qd__focus" data-focus="1" role="img" aria-label="专注"><i></i><i></i><i></i></span><span class="qd__steady" data-steady="1" hidden>稳手</span></div>
            <div class="qd__last" data-last="1">上回合 · —</div>
          </div>
        </div>
      </div>
      <div class="qd__bottom">
        <div class="qd__hint" data-hint>准备就绪…</div>
        <div class="qd__goals" data-goals hidden></div>
        <div class="qd__rule" data-rule>绿字「开火!」才准拔枪 · 抢跑判负</div>
      </div>
      <button class="qd__focus-btn" type="button" data-focus-btn hidden>稳手<small>F</small><span>−2 专注</span></button>
      <div class="qd__sr" role="status" aria-live="assertive"></div>
    `;
    stage.appendChild(root);

    const canvas = root.querySelector('.qd__canvas');
    const cvs = canvas.getContext('2d');
    const el = {
      card0: root.querySelector('[data-card="0"]'),
      card1: root.querySelector('[data-card="1"]'),
      name: [root.querySelector('[data-name="0"]'), root.querySelector('[data-name="1"]')],
      pips: [root.querySelector('[data-pips="0"]'), root.querySelector('[data-pips="1"]')],
      pts: [root.querySelector('[data-pts="0"]'), root.querySelector('[data-pts="1"]')],
      res: [root.querySelector('[data-res="0"]'), root.querySelector('[data-res="1"]')],
      focus: [root.querySelector('[data-focus="0"]'), root.querySelector('[data-focus="1"]')],
      steady: [root.querySelector('[data-steady="0"]'), root.querySelector('[data-steady="1"]')],
      last: [root.querySelector('[data-last="0"]'), root.querySelector('[data-last="1"]')],
      you: [root.querySelector('[data-you="0"]'), root.querySelector('[data-you="1"]')],
      round: root.querySelector('[data-round]'),
      max: root.querySelector('[data-max]'),
      tag: root.querySelector('[data-tag]'),
      meta: root.querySelector('[data-meta]'),
      goals: root.querySelector('[data-goals]'),
      focusBtn: root.querySelector('[data-focus-btn]'),
      hint: root.querySelector('[data-hint]'),
      rule: root.querySelector('[data-rule]'),
      live: root.querySelector('.qd__sr'),
    };
    if (el.goals) el.goals.textContent = S2_GOAL_LINE;
    el.name[0].textContent = names[0];
    el.name[1].textContent = names[1];
    el.name[0].title = names[0];
    el.name[1].title = names[1];
    el.you[mySlot].hidden = false;
    el.card0.style.setProperty('--pc', P_COLORS[0]);
    el.card0.style.setProperty('--pc-soft', rgba(P_RGB[0], 0.42));
    el.card1.style.setProperty('--pc', P_COLORS[1]);
    el.card1.style.setProperty('--pc-soft', rgba(P_RGB[1], 0.42));

    // CSS 兜底：App 通常会自动注入 /css/games/quick-draw.css；若没找到就自己补一个。
    let cssLink = null;
    try {
      const found = document.querySelector('link[href*="games/quick-draw.css"]');
      if (!found) {
        cssLink = document.createElement('link');
        cssLink.rel = 'stylesheet';
        cssLink.href = '/css/games/quick-draw.css';
        cssLink.dataset.qdCss = '1';
        document.head.appendChild(cssLink);
      }
    } catch (_) {
      /* ignore */
    }

    try {
      S.reduced = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    } catch (_) {
      S.reduced = false;
    }

    // 画布辅助：离屏背景、噪点纹理
    let L = null;
    let backdrop = null;
    let noiseCanvas = null;

    /* =====================================================================
     * 2. 布局 & 静态背景
     * ===================================================================== */
    function computeLayout(w, h) {
      const portrait = w / h < 0.82;
      const horizon = Math.round(h * (portrait ? 0.6 : 0.585));
      const sunR = Math.min(w * (portrait ? 0.31 : 0.168), h * 0.195);
      const sun = { x: w * 0.5, y: horizon - sunR * 0.62, r: sunR };
      const charH = portrait ? Math.min(w * 0.42, h * 0.25) : Math.min(w * 0.2, h * 0.46);
      const feetY = horizon + h * (portrait ? 0.155 : 0.14);
      const chars = [0, 1].map((slot) => ({
        slot,
        x: w * (slot === 0 ? (portrait ? 0.18 : 0.155) : (portrait ? 0.82 : 0.845)),
        feetY,
        dir: slot === 0 ? 1 : -1,
        s: charH / 320,
        charH,
      }));
      return {
        w,
        h,
        portrait,
        horizon,
        sun,
        charH,
        feetY,
        chars,
        bannerY: Math.round(h * (portrait ? 0.325 : 0.34)),
        labelY: Math.min(h - 62, Math.round(feetY + charH * 0.115 + 22)),
        midY: horizon - h * 0.1,
      };
    }

    function makeSunLayer(radius) {
      const d = Math.max(4, Math.ceil(radius * 2.4));
      const c = document.createElement('canvas');
      c.width = d;
      c.height = d;
      const g = c.getContext('2d');
      const cx = d / 2;
      const cy = d / 2;
      g.save();
      g.beginPath();
      g.arc(cx, cy, radius, 0, TAU);
      g.clip();
      const gr = g.createLinearGradient(0, cy - radius, 0, cy + radius);
      gr.addColorStop(0, '#fff7cc');
      gr.addColorStop(0.3, '#ffe08a');
      gr.addColorStop(0.55, '#ffb04a');
      gr.addColorStop(0.78, '#ff6a38');
      gr.addColorStop(1, '#e0362b');
      g.fillStyle = gr;
      g.fillRect(0, 0, d, d);
      // 复古横切缝（synthwave 落日）
      g.globalCompositeOperation = 'destination-out';
      const slatStart = cy + radius * 0.1;
      const slatEnd = cy + radius * 1.04;
      const count = 6;
      for (let i = 0; i < count; i += 1) {
        const t = i / (count - 1);
        const yy = lerp(slatStart, slatEnd, t * t * 0.78 + t * 0.22);
        const th = lerp(radius * 0.03, radius * 0.09, t);
        g.fillRect(0, yy, d, th);
      }
      g.restore();
      return { canvas: c, d };
    }

    function drawWantedPoster(g, cx, cy, pw, ph, rot) {
      g.save();
      g.translate(cx, cy);
      g.rotate(rot);
      // 纸影
      g.fillStyle = 'rgba(0,0,0,.42)';
      g.fillRect(-pw / 2 + 4, -ph / 2 + 5, pw, ph);
      const pg = g.createLinearGradient(0, -ph / 2, 0, ph / 2);
      pg.addColorStop(0, '#f4e3bd');
      pg.addColorStop(0.6, '#e3ca98');
      pg.addColorStop(1, '#c6a56c');
      g.fillStyle = pg;
      g.fillRect(-pw / 2, -ph / 2, pw, ph);
      // 卷角
      g.fillStyle = 'rgba(10,6,18,.86)';
      g.beginPath();
      g.moveTo(pw / 2, ph / 2 - pw * 0.14);
      g.lineTo(pw / 2 - pw * 0.14, ph / 2);
      g.lineTo(pw / 2, ph / 2);
      g.closePath();
      g.fill();
      // 边框
      g.strokeStyle = 'rgba(48,28,18,.82)';
      g.lineWidth = Math.max(1.5, pw * 0.035);
      g.strokeRect(-pw / 2 + pw * 0.06, -ph / 2 + ph * 0.05, pw - pw * 0.12, ph - ph * 0.1);
      // 文字
      g.fillStyle = '#2c1a12';
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.font = `900 ${pw * 0.225}px ${FONT}`;
      g.fillText('WANTED', 0, -ph * 0.33);
      // 通缉头像剪影（戴帽）
      const hr = pw * 0.23;
      g.fillStyle = '#2c1a12';
      g.beginPath();
      g.ellipse(0, -ph * 0.06, hr * 0.62, hr * 0.7, 0, 0, TAU);
      g.fill();
      rr(g, -hr * 1.02, -ph * 0.06 - hr * 0.62, hr * 2.04, hr * 0.2, hr * 0.1);
      g.fill();
      rr(g, -hr * 0.56, -ph * 0.06 - hr * 0.98, hr * 1.12, hr * 0.48, hr * 0.16);
      g.fill();
      // 小字
      g.fillStyle = 'rgba(44,26,18,.92)';
      g.font = `800 ${pw * 0.1}px ${FONT}`;
      g.fillText('DEAD OR ALIVE', 0, ph * 0.13);
      g.font = `900 ${pw * 0.23}px ${FONT}`;
      g.fillText('0.2s', 0, ph * 0.28);
      g.font = `800 ${pw * 0.09}px ${FONT}`;
      g.fillText('REWARD', 0, ph * 0.4);
      // 钉子
      g.fillStyle = '#3a2418';
      for (const [nx, ny] of [
        [-pw * 0.36, -ph * 0.4],
        [pw * 0.36, -ph * 0.4],
      ]) {
        g.beginPath();
        g.arc(nx, ny, Math.max(1.4, pw * 0.032), 0, TAU);
        g.fill();
      }
      g.restore();
    }

    function drawCactus(g, x, baseY, hgt, color) {
      const tw = Math.max(3, hgt * 0.14);
      g.save();
      g.strokeStyle = color;
      g.fillStyle = color;
      g.lineCap = 'round';
      g.lineJoin = 'round';
      // 主干
      g.lineWidth = tw;
      g.beginPath();
      g.moveTo(x, baseY);
      g.lineTo(x, baseY - hgt * 0.86);
      g.stroke();
      // 左臂
      g.lineWidth = tw * 0.82;
      g.beginPath();
      g.moveTo(x, baseY - hgt * 0.44);
      g.quadraticCurveTo(x - hgt * 0.34, baseY - hgt * 0.44, x - hgt * 0.34, baseY - hgt * 0.56);
      g.lineTo(x - hgt * 0.34, baseY - hgt * 0.76);
      g.stroke();
      // 右臂
      g.beginPath();
      g.moveTo(x, baseY - hgt * 0.56);
      g.quadraticCurveTo(x + hgt * 0.3, baseY - hgt * 0.56, x + hgt * 0.3, baseY - hgt * 0.68);
      g.lineTo(x + hgt * 0.3, baseY - hgt * 0.88);
      g.stroke();
      // 小高光
      g.strokeStyle = 'rgba(255,170,120,.16)';
      g.lineWidth = Math.max(1, tw * 0.16);
      g.beginPath();
      g.moveTo(x - tw * 0.34, baseY - hgt * 0.84);
      g.lineTo(x - tw * 0.34, baseY - hgt * 0.08);
      g.stroke();
      g.restore();
    }

    function drawBuilding(g, o) {
      const { x, baseY, bw, bodyH, frontH, sign, frontFill = '#1d0f2c', bodyFill = '#150b22' } = o;
      const topFront = baseY - frontH;
      const topBody = baseY - bodyH;
      // 主体
      g.fillStyle = bodyFill;
      g.fillRect(x, topBody, bw, bodyH + 2);
      // 假门面（false front）
      g.fillStyle = frontFill;
      g.fillRect(x - bw * 0.04, topFront, bw * 1.08, frontH - bodyH + 4);
      // 顶部檐口
      g.fillStyle = '#2a163c';
      g.fillRect(x - bw * 0.06, topFront - 3, bw * 1.12, 5);
      g.fillStyle = 'rgba(255,181,71,.4)';
      g.fillRect(x - bw * 0.06, topFront - 3, bw * 1.12, 1.2);
      // 招牌
      const fs = Math.max(8, Math.min(bw * 0.155, frontH * 0.23));
      g.save();
      g.font = `900 ${fs}px ${FONT}`;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillStyle = 'rgba(255,190,110,.92)';
      g.shadowColor = 'rgba(255,140,70,.9)';
      g.shadowBlur = fs * 0.8;
      g.fillText(sign, x + bw / 2, topFront + frontH * 0.17);
      g.restore();
      // 门廊顶 + 柱子
      const porchY = topBody + bodyH * 0.16;
      g.fillStyle = '#120a1d';
      g.fillRect(x - bw * 0.08, porchY, bw * 1.16, Math.max(2, bodyH * 0.035));
      g.fillStyle = 'rgba(255,170,110,.22)';
      g.fillRect(x - bw * 0.08, porchY, bw * 1.16, 1);
      const postW = Math.max(2, bw * 0.022);
      for (const px of [x - bw * 0.04, x + bw * 0.32, x + bw * 0.7, x + bw * 1.02]) {
        g.fillStyle = '#0e0818';
        g.fillRect(px, porchY, postW, baseY - porchY);
      }
      // 暖光窗
      const winY = topBody + bodyH * 0.34;
      const winH = Math.max(6, bodyH * 0.24);
      const winW = Math.max(8, bw * 0.14);
      for (const wx of [x + bw * 0.12, x + bw * 0.6]) {
        const wg = g.createLinearGradient(0, winY, 0, winY + winH);
        wg.addColorStop(0, 'rgba(255,214,140,.86)');
        wg.addColorStop(1, 'rgba(255,150,80,.5)');
        g.fillStyle = wg;
        g.fillRect(wx, winY, winW, winH);
        g.fillStyle = 'rgba(20,10,24,.8)';
        g.fillRect(wx + winW * 0.46, winY, Math.max(1, winW * 0.08), winH);
        g.fillRect(wx, winY + winH * 0.46, winW, Math.max(1, winH * 0.08));
        // 窗光晕
        g.save();
        g.globalCompositeOperation = 'lighter';
        g.fillStyle = 'rgba(255,170,90,.08)';
        g.beginPath();
        g.ellipse(wx + winW / 2, winY + winH / 2, winW * 1.6, winH * 1.3, 0, 0, TAU);
        g.fill();
        g.restore();
      }
      // 门
      const doorW = Math.max(8, bw * 0.12);
      g.fillStyle = 'rgba(8,5,14,.92)';
      rr(g, x + bw * 0.42, baseY - bodyH * 0.44, doorW, bodyH * 0.44, doorW * 0.3);
      g.fill();
      // 底部阴影
      g.fillStyle = 'rgba(5,3,10,.55)';
      g.fillRect(x - bw * 0.06, baseY - 2, bw * 1.12, 5);
    }

    function drawPole(g, x, baseY, topY, w) {
      const poleW = Math.max(3, w * 0.0045);
      g.fillStyle = '#0d0817';
      g.fillRect(x - poleW / 2, topY, poleW, baseY - topY);
      // 高光边
      g.fillStyle = 'rgba(255,150,90,.14)';
      g.fillRect(x - poleW / 2, topY, Math.max(1, poleW * 0.3), baseY - topY);
      const armH = Math.max(2, poleW * 0.7);
      for (const [ty, half] of [
        [topY + (baseY - topY) * 0.07, w * 0.036],
        [topY + (baseY - topY) * 0.14, w * 0.028],
      ]) {
        g.fillStyle = '#0d0817';
        rr(g, x - half, ty, half * 2, armH, armH * 0.4);
        g.fill();
        // 绝缘子
        g.fillStyle = '#1c1029';
        for (const k of [-0.86, -0.45, 0.45, 0.86]) {
          g.beginPath();
          g.arc(x + half * k, ty - armH * 0.4, Math.max(1.4, poleW * 0.42), 0, TAU);
          g.fill();
        }
      }
    }

    function drawWire(g, x1, y1, x2, y2, sag, alpha = 0.9) {
      g.save();
      g.strokeStyle = `rgba(8,5,14,${alpha})`;
      g.lineWidth = Math.max(1.1, Math.min(1.8, L.w * 0.0014));
      g.beginPath();
      g.moveTo(x1, y1);
      g.quadraticCurveTo((x1 + x2) / 2, Math.max(y1, y2) + sag * 2, x2, y2);
      g.stroke();
      g.restore();
    }

    function drawBackdropInto(g, w, h) {
      const portrait = L.portrait;
      const horizon = L.horizon;
      const sun = L.sun;
      const rnd = makeRng(0x0d0c0a);

      /* ---- 天空 ---- */
      const sky = g.createLinearGradient(0, 0, 0, horizon);
      sky.addColorStop(0, '#05040d');
      sky.addColorStop(0.26, '#0e0920');
      sky.addColorStop(0.5, '#21102f');
      sky.addColorStop(0.7, '#451431');
      sky.addColorStop(0.84, '#802030');
      sky.addColorStop(0.94, '#c23a29');
      sky.addColorStop(1, '#ff6d34');
      g.fillStyle = sky;
      g.fillRect(0, 0, w, horizon + 2);

      /* ---- 星星 ---- */
      for (let i = 0; i < 130; i += 1) {
        const x = rnd() * w;
        const y = rnd() * rnd() * horizon * 0.82;
        const r = 0.5 + rnd() * 1.35;
        const a = 0.18 + rnd() * 0.62 * (1 - y / (horizon * 0.9));
        g.fillStyle = `rgba(255,244,230,${a})`;
        g.beginPath();
        g.arc(x, y, r, 0, TAU);
        g.fill();
      }
      // 几颗十字亮星
      for (let i = 0; i < 7; i += 1) {
        const x = rnd() * w;
        const y = rnd() * horizon * 0.5;
        const r = 4 + rnd() * 6;
        g.save();
        g.translate(x, y);
        g.fillStyle = 'rgba(255,244,230,.7)';
        g.fillRect(-r, -0.7, r * 2, 1.4);
        g.fillRect(-0.7, -r, 1.4, r * 2);
        g.restore();
      }
      // 记录少量闪烁星（动态层用）
      S.stars = [];
      for (let i = 0; i < 16; i += 1) {
        S.stars.push({
          x: rnd() * w,
          y: rnd() * horizon * 0.55,
          r: 1 + rnd() * 1.6,
          sp: 0.6 + rnd() * 1.8,
          ph: rnd() * TAU,
        });
      }

      /* ---- 落日 ---- */
      const glow = g.createRadialGradient(sun.x, sun.y, sun.r * 0.2, sun.x, sun.y, sun.r * 3.6);
      glow.addColorStop(0, 'rgba(255,164,86,.52)');
      glow.addColorStop(0.32, 'rgba(255,98,62,.3)');
      glow.addColorStop(0.65, 'rgba(210,50,70,.14)');
      glow.addColorStop(1, 'rgba(120,30,90,0)');
      g.fillStyle = glow;
      g.fillRect(0, 0, w, horizon + 2);
      const sl = makeSunLayer(sun.r);
      g.drawImage(sl.canvas, sun.x - sl.d / 2, sun.y - sl.d / 2);
      g.save();
      g.strokeStyle = 'rgba(255,214,150,.5)';
      g.lineWidth = Math.max(1, sun.r * 0.018);
      g.beginPath();
      g.arc(sun.x, sun.y, sun.r, 0, TAU);
      g.stroke();
      g.restore();
      // 地平线暖雾
      const haze = g.createLinearGradient(0, horizon - h * 0.1, 0, horizon + 2);
      haze.addColorStop(0, 'rgba(255,120,70,0)');
      haze.addColorStop(1, 'rgba(255,140,84,.32)');
      g.fillStyle = haze;
      g.fillRect(0, horizon - h * 0.1, w, h * 0.1 + 2);

      /* ---- 远山 / 台地 ---- */
      function ridge(points, fill, rimAlpha = 0.3) {
        g.save();
        g.beginPath();
        g.moveTo(0, horizon + 2);
        for (const [px, ph] of points) g.lineTo(px * w, horizon + 2 - ph * h);
        g.lineTo(w, horizon + 2);
        g.closePath();
        g.fillStyle = fill;
        g.fill();
        // 顶部受光边
        g.beginPath();
        let first = true;
        for (const [px, ph] of points) {
          const x = px * w;
          const y = horizon + 2 - ph * h;
          if (first) {
            g.moveTo(x, y);
            first = false;
          } else g.lineTo(x, y);
        }
        const rg = g.createLinearGradient(0, 0, w, 0);
        rg.addColorStop(0, `rgba(255,150,100,${rimAlpha * 0.35})`);
        rg.addColorStop(0.5, `rgba(255,190,120,${rimAlpha})`);
        rg.addColorStop(1, `rgba(255,130,100,${rimAlpha * 0.4})`);
        g.strokeStyle = rg;
        g.lineWidth = 1.4;
        g.stroke();
        g.restore();
      }
      const farRidge = [
        [0, 0.018],
        [0.04, 0.045],
        [0.075, 0.02],
        [0.11, 0.062],
        [0.155, 0.072],
        [0.185, 0.112],
        [0.225, 0.118],
        [0.255, 0.066],
        [0.3, 0.052],
        [0.345, 0.02],
        [0.4, 0.026],
        [0.445, 0.055],
        [0.48, 0.04],
        [0.515, 0.02],
        [0.56, 0.024],
        [0.6, 0.04],
        [0.64, 0.032],
        [0.672, 0.088],
        [0.712, 0.096],
        [0.748, 0.05],
        [0.79, 0.044],
        [0.83, 0.084],
        [0.87, 0.09],
        [0.905, 0.042],
        [0.95, 0.03],
        [1, 0.018],
      ];
      ridge(farRidge, '#2a1033', 0.34);
      const nearRidge = [
        [0, 0.008],
        [0.05, 0.022],
        [0.1, 0.012],
        [0.16, 0.042],
        [0.22, 0.048],
        [0.27, 0.02],
        [0.33, 0.014],
        [0.39, 0.034],
        [0.45, 0.026],
        [0.5, 0.012],
        [0.57, 0.018],
        [0.63, 0.034],
        [0.69, 0.028],
        [0.75, 0.046],
        [0.81, 0.04],
        [0.86, 0.016],
        [0.92, 0.024],
        [1, 0.01],
      ];
      ridge(nearRidge, '#1b0b25', 0.22);

      /* ---- 地面 ---- */
      const ground = g.createLinearGradient(0, horizon, 0, h);
      ground.addColorStop(0, '#3a1731');
      ground.addColorStop(0.22, '#271129');
      ground.addColorStop(0.58, '#130b1e');
      ground.addColorStop(1, '#070510');
      g.fillStyle = ground;
      g.fillRect(0, horizon, w, h - horizon);
      // 落日在地面的反光
      g.save();
      g.beginPath();
      g.rect(0, horizon, w, h - horizon);
      g.clip();
      const refl = g.createRadialGradient(sun.x, horizon, 0, sun.x, horizon, Math.max(w * 0.52, h * 0.72));
      refl.addColorStop(0, 'rgba(255,164,92,.42)');
      refl.addColorStop(0.36, 'rgba(255,110,74,.17)');
      refl.addColorStop(1, 'rgba(255,80,60,0)');
      g.fillStyle = refl;
      g.fillRect(0, horizon, w, h - horizon);
      // 透视街道线
      const vx = sun.x;
      const vy = horizon + 1;
      const lineXs = [-0.28, 0.03, 0.17, 0.33, 0.5, 0.67, 0.83, 0.97, 1.28];
      for (let i = 0; i < lineXs.length; i += 1) {
        const bx = lineXs[i] * w;
        const lg = g.createLinearGradient(0, vy, 0, h);
        lg.addColorStop(0, 'rgba(255,180,120,.02)');
        lg.addColorStop(0.35, 'rgba(255,180,120,.11)');
        lg.addColorStop(1, 'rgba(255,170,110,.035)');
        g.strokeStyle = lg;
        g.lineWidth = 1 + (i % 2) * 0.5;
        g.beginPath();
        g.moveTo(vx, vy);
        g.lineTo(bx, h);
        g.stroke();
      }
      // 横向地层线
      for (let i = 1; i <= 9; i += 1) {
        const t = i / 9;
        const yy = horizon + (h - horizon) * Math.pow(t, 1.85);
        g.strokeStyle = 'rgba(6,3,12,.34)';
        g.lineWidth = 1 + t * 1.4;
        g.beginPath();
        g.moveTo(0, yy);
        g.lineTo(w, yy);
        g.stroke();
        g.strokeStyle = `rgba(255,170,110,${0.05 + 0.05 * (1 - t)})`;
        g.lineWidth = 1;
        g.beginPath();
        g.moveTo(0, yy - 1.4);
        g.lineTo(w, yy - 1.4);
        g.stroke();
      }
      // 碎石子 / 干草簇
      for (let i = 0; i < 46; i += 1) {
        const t = rnd();
        const yy = horizon + (h - horizon) * (0.08 + 0.88 * t);
        const xx = rnd() * w;
        const sz = 1 + t * 2.4;
        g.fillStyle = `rgba(8,5,14,${0.35 + rnd() * 0.3})`;
        g.beginPath();
        g.ellipse(xx, yy, sz * 2.4, sz * 0.8, 0, 0, TAU);
        g.fill();
      }
      g.restore();

      /* ---- 远处小屋 ---- */
      const shacks = portrait
        ? [
            [0.27, 0.036, 0.07],
            [0.36, 0.025, 0.055],
            [0.67, 0.03, 0.06],
          ]
        : [
            [0.255, 0.032, 0.05],
            [0.3, 0.022, 0.036],
            [0.68, 0.028, 0.044],
            [0.72, 0.036, 0.052],
          ];
      for (const [fx, fh, fw] of shacks) {
        const bx = fx * w;
        const bw = fw * w;
        const bh = fh * h;
        g.fillStyle = '#150a20';
        g.fillRect(bx, horizon - bh, bw, bh + 2);
        g.beginPath();
        g.moveTo(bx - bw * 0.08, horizon - bh);
        g.lineTo(bx + bw * 0.5, horizon - bh - bh * 0.5);
        g.lineTo(bx + bw * 1.08, horizon - bh);
        g.closePath();
        g.fill();
        g.fillStyle = 'rgba(255,190,110,.5)';
        g.fillRect(bx + bw * 0.3, horizon - bh * 0.62, Math.max(1.5, bw * 0.14), Math.max(1.5, bh * 0.2));
      }

      /* ---- 左：酒馆 SALOON ---- */
      {
        const bw = w * (portrait ? 0.29 : 0.235);
        const x = -w * (portrait ? 0.035 : 0.022);
        drawBuilding(g, {
          x,
          baseY: horizon + 3,
          bw,
          bodyH: h * (portrait ? 0.1 : 0.125),
          frontH: h * (portrait ? 0.165 : 0.21),
          sign: 'SALOON',
        });
      }
      /* ---- 右：枪店 GUNS ---- */
      {
        const bw = w * (portrait ? 0.3 : 0.24);
        const x = w - bw * 1.005 + w * 0.012;
        drawBuilding(g, {
          x,
          baseY: horizon + 3,
          bw,
          bodyH: h * (portrait ? 0.095 : 0.118),
          frontH: h * (portrait ? 0.155 : 0.19),
          sign: 'GUNS',
        });
      }

      /* ---- 电线杆与电线 ---- */
      {
        const topY = horizon - h * 0.335;
        const baseY = horizon + h * 0.045;
        const px1 = w * 0.345;
        const px2 = w * 0.655;
        drawPole(g, px1, baseY, topY, w);
        drawPole(g, px2, baseY, topY, w);
        const ay1 = topY + (baseY - topY) * 0.07;
        const ay2 = topY + (baseY - topY) * 0.14;
        for (const [off, sag] of [
          [0, 0.028],
          [0.028, 0.036],
          [0.056, 0.044],
        ]) {
          const y = ay1 - 3 + off * (baseY - topY) * 0.1;
          drawWire(g, -10, y - h * 0.012, px1 - w * 0.036 * 0.86, ay1 + off * 2, h * sag);
          drawWire(g, px1 + w * 0.036 * 0.86, ay1 + off * 2, px2 - w * 0.036 * 0.86, ay1 + off * 2, h * sag * 0.8);
          drawWire(g, px2 + w * 0.036 * 0.86, ay1 + off * 2, w + 10, y - h * 0.018, h * sag);
        }
        // 第二层横担的线
        drawWire(g, -10, ay2 - 2, px1 - w * 0.028 * 0.86, ay2, h * 0.026);
        drawWire(g, px1 + w * 0.028 * 0.86, ay2, px2 - w * 0.028 * 0.86, ay2, h * 0.02);
        drawWire(g, px2 + w * 0.028 * 0.86, ay2, w + 10, ay2 - 2, h * 0.026);
      }

      /* ---- 远处风车 / 水塔（右侧） ---- */
      {
        const wx = w * (portrait ? 0.935 : 0.925);
        const wy = horizon + 2;
        const wh = h * (portrait ? 0.2 : 0.26);
        g.save();
        g.strokeStyle = '#120a1d';
        g.fillStyle = '#120a1d';
        g.lineWidth = Math.max(2, w * 0.0032);
        // 支架
        g.beginPath();
        g.moveTo(wx - wh * 0.16, wy);
        g.lineTo(wx, wy - wh);
        g.lineTo(wx + wh * 0.16, wy);
        g.stroke();
        for (let i = 1; i < 4; i += 1) {
          const t = i / 4;
          const yy = wy - wh * t;
          const half = wh * 0.16 * (1 - t);
          g.beginPath();
          g.moveTo(wx - half, yy);
          g.lineTo(wx + half, yy);
          g.stroke();
          if (i < 3) {
            const t2 = (i + 1) / 4;
            const yy2 = wy - wh * t2;
            const half2 = wh * 0.16 * (1 - t2);
            g.beginPath();
            g.moveTo(wx - half, yy);
            g.lineTo(wx + half2, yy2);
            g.moveTo(wx + half, yy);
            g.lineTo(wx - half2, yy2);
            g.stroke();
          }
        }
        // 水罐
        g.fillStyle = '#1d102c';
        rr(g, wx - wh * 0.19, wy - wh * 1.22, wh * 0.38, wh * 0.26, wh * 0.05);
        g.fill();
        g.beginPath();
        g.moveTo(wx - wh * 0.22, wy - wh * 1.22);
        g.lineTo(wx, wy - wh * 1.42);
        g.lineTo(wx + wh * 0.22, wy - wh * 1.22);
        g.closePath();
        g.fill();
        g.fillStyle = 'rgba(255,170,110,.2)';
        g.fillRect(wx - wh * 0.19, wy - wh * 1.21, wh * 0.38, Math.max(1, wh * 0.015));
        g.restore();
      }

      /* ---- 仙人掌 ---- */
      {
        const col = '#0b0714';
        // 前景大株（两侧边缘）
        drawCactus(g, w * 0.042, horizon + h * 0.205, Math.min(h * 0.3, w * 0.22), col);
        drawCactus(g, w * 0.958, horizon + h * 0.215, Math.min(h * 0.27, w * 0.2), col);
        // 中远景
        drawCactus(g, w * 0.275, horizon + h * 0.022, h * 0.085, '#1a0c26');
        drawCactus(g, w * 0.705, horizon + h * 0.028, h * 0.1, '#170b23');
        drawCactus(g, w * 0.92, horizon + h * 0.03, h * 0.06, '#1c0d29');
      }

      /* ---- 左右下角剪影草丛 ---- */
      {
        const drawTuft = (bx, by, s, flip) => {
          g.save();
          g.translate(bx, by);
          g.scale(flip, 1);
          g.fillStyle = '#06040d';
          for (let i = 0; i < 9; i += 1) {
            const a = -0.9 + i * 0.22 + hash(i + bx) * 0.12;
            const len = s * (0.5 + hash(i * 3 + by) * 0.7);
            g.beginPath();
            g.moveTo(0, 0);
            g.quadraticCurveTo(Math.sin(a) * len * 0.5, -len * 0.6, Math.sin(a) * len, -len);
            g.quadraticCurveTo(Math.sin(a) * len * 0.4 + 6, -len * 0.5, 7, 0);
            g.closePath();
            g.fill();
          }
          g.restore();
        };
        drawTuft(-w * 0.01, h + 4, h * 0.14, 1);
        drawTuft(w * 1.01, h + 4, h * 0.15, -1);
      }

      /* ---- 悬赏海报（仅宽屏，放前景两角避免挡人） ---- */
      if (!portrait && w >= 720) {
        const pw = clamp(w * 0.066, 56, 118);
        const ph = pw * 1.34;
        drawWantedPoster(g, w * 0.052, h * 0.865, pw, ph, -0.09);
        drawWantedPoster(g, w * 0.948, h * 0.875, pw * 0.9, ph * 0.9, 0.08);
      } else if (portrait) {
        // 竖屏：小海报贴在两人之间的街面上，不被人挡
        const pw = clamp(w * 0.135, 40, 66);
        drawWantedPoster(g, w * 0.5, L.horizon + h * 0.04, pw, pw * 1.34, 0.04);
      }

      /* ---- 地平线亮线 ---- */
      const hl = g.createLinearGradient(0, 0, w, 0);
      hl.addColorStop(0, 'rgba(255,150,100,0)');
      hl.addColorStop(0.5, 'rgba(255,190,120,.4)');
      hl.addColorStop(1, 'rgba(255,150,100,0)');
      g.fillStyle = hl;
      g.fillRect(0, horizon - 1, w, 2);
    }

    function buildBackdrop() {
      if (!S.w || !S.h) return;
      const dpr = S.dpr;
      const c = document.createElement('canvas');
      c.width = Math.max(2, Math.round(S.w * dpr));
      c.height = Math.max(2, Math.round(S.h * dpr));
      const g = c.getContext('2d');
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      drawBackdropInto(g, S.w, S.h);
      backdrop = c;
    }

    function buildNoise() {
      try {
        const c = document.createElement('canvas');
        c.width = 128;
        c.height = 128;
        const g = c.getContext('2d');
        const img = g.createImageData(128, 128);
        const rnd = makeRng(0x9e3779b9);
        for (let i = 0; i < img.data.length; i += 4) {
          const v = 180 + Math.floor(rnd() * 75);
          img.data[i] = v;
          img.data[i + 1] = v;
          img.data[i + 2] = v;
          img.data[i + 3] = Math.floor(rnd() * 70);
        }
        g.putImageData(img, 0, 0);
        noiseCanvas = c;
      } catch (_) {
        noiseCanvas = null;
      }
    }

    function resize() {
      const rect = root.getBoundingClientRect();
      const w = Math.max(240, Math.round(rect.width || stage.clientWidth || window.innerWidth || 960));
      const h = Math.max(280, Math.round(rect.height || stage.clientHeight || window.innerHeight || 540));
      let dpr = 1;
      try {
        dpr = clamp(window.devicePixelRatio || 1, 1, 2);
      } catch (_) {
        dpr = 1;
      }
      if (w === S.w && h === S.h && dpr === S.dpr) return;
      S.w = w;
      S.h = h;
      S.dpr = dpr;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      L = computeLayout(w, h);
      buildBackdrop();
      initMotes();
    }

    function initMotes() {
      const rnd = makeRng(0x51f15e);
      S.motes = [];
      const count = S.reduced ? 10 : 26;
      for (let i = 0; i < count; i += 1) {
        S.motes.push({
          x: rnd() * S.w,
          y: L.horizon - S.h * 0.1 + rnd() * (S.h - L.horizon + S.h * 0.1),
          vx: -(8 + rnd() * 26),
          vy: -(2 + rnd() * 10),
          r: 0.7 + rnd() * 2.2,
          a: 0.16 + rnd() * 0.4,
          ph: rnd() * TAU,
          sp: 0.5 + rnd() * 1.6,
        });
      }
    }

    /* =====================================================================
     * 3. 时间 / 音频 / 提示 / 粒子 / Cue
     * ===================================================================== */
    const perfNow = () =>
      typeof performance !== 'undefined' && typeof performance.now === 'function'
        ? performance.now()
        : Date.now();
    const num = (v, fb) => (typeof v === 'number' && Number.isFinite(v) ? v : fb);
    const panOf = (slot) => (slot === 1 ? P_PAN[1] : P_PAN[0]);

    let audioReady = false;
    function sfx(name, opts) {
      if (S.destroyed) return;
      try {
        if (audio && typeof audio.sfx === 'function') audio.sfx(name, opts || {});
      } catch (_) {
        /* 音频失败不影响游戏 */
      }
    }
    function startDuelMusic() {
      try {
        if (audio && typeof audio.startMusic === 'function') {
          audio.startMusic('duel');
          audioReady = true;
        }
      } catch (_) {
        /* ignore */
      }
    }

    function cue(at, fn) {
      S.cues.push({ at, fn: typeof fn === 'function' ? fn : () => {} });
    }
    function runCues(now) {
      if (!S.cues.length) return;
      S.cues.sort((a, b) => a.at - b.at);
      let guard = 0;
      while (S.cues.length && S.cues[0].at <= now && guard < 48) {
        guard += 1;
        const c = S.cues.shift();
        try {
          c.fn(now);
        } catch (_) {
          /* 单个演出回调出错不影响循环 */
        }
      }
    }
    function clearCues() {
      S.cues.length = 0;
    }

    // 粒子：全部为本地视觉；坐标是世界坐标（在镜头变换内绘制）
    function spawnPart(p) {
      if (S.parts.length > 260) S.parts.shift();
      S.parts.push({
        kind: 'dust',
        x: 0,
        y: 0,
        vx: 0,
        vy: 0,
        g: 0,
        drag: 0,
        rot: 0,
        vr: 0,
        size: 4,
        grow: 0,
        rgb: [255, 220, 180],
        alpha: 1,
        age: 0,
        life: 0.7,
        additive: false,
        text: '',
        weight: 900,
        ...p,
      });
    }
    function updateParts(dt) {
      const parts = S.parts;
      for (let i = parts.length - 1; i >= 0; i -= 1) {
        const p = parts[i];
        p.age += dt;
        if (p.age >= p.life) {
          parts.splice(i, 1);
          continue;
        }
        p.vy += p.g * dt;
        if (p.drag) {
          const d = Math.exp(-p.drag * dt);
          p.vx *= d;
          p.vy *= d;
        }
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.rot += p.vr * dt;
      }
    }
    function spawnDust(x, y, count, opts = {}) {
      const rgb = opts.rgb || [196, 146, 112];
      const power = opts.power == null ? 1 : opts.power;
      const n = S.reduced ? Math.ceil(count * 0.5) : count;
      for (let i = 0; i < n; i += 1) {
        spawnPart({
          kind: 'dust',
          x: x + (Math.random() - 0.5) * (opts.spread || 70),
          y: y + (Math.random() - 0.5) * 10,
          vx: (Math.random() - 0.5) * 110 * power - 18 * power,
          vy: -(6 + Math.random() * 30) * power,
          g: 14,
          drag: 1.5,
          size: 9 + Math.random() * 22,
          grow: 18,
          life: 0.55 + Math.random() * 0.55,
          alpha: 0.42 + Math.random() * 0.2,
          rgb,
        });
      }
    }
    function spawnSparks(x, y, count, rgbs, power = 300) {
      const n = S.reduced ? Math.ceil(count * 0.5) : count;
      for (let i = 0; i < n; i += 1) {
        const a = Math.random() * TAU;
        const sp = (0.25 + Math.random() * 0.9) * power;
        spawnPart({
          kind: 'spark',
          x,
          y,
          vx: Math.cos(a) * sp,
          vy: Math.sin(a) * sp - 50,
          g: 460,
          drag: 1.7,
          life: 0.22 + Math.random() * 0.36,
          size: 1.3 + Math.random() * 2,
          rgb: rgbs[i % rgbs.length],
          additive: true,
        });
      }
    }
    function spawnRing(x, y, radius, life, rgb, alpha = 0.85) {
      spawnPart({ kind: 'ring', x, y, size: radius, life, alpha, rgb, additive: true });
    }
    function spawnSmoke(x, y, count, rgb = [170, 150, 170], power = 1) {
      const n = S.reduced ? Math.ceil(count * 0.5) : count;
      for (let i = 0; i < n; i += 1) {
        spawnPart({
          kind: 'smoke',
          x: x + (Math.random() - 0.5) * 8,
          y: y + (Math.random() - 0.5) * 8,
          vx: (Math.random() - 0.5) * 46 * power,
          vy: -(14 + Math.random() * 40) * power,
          g: -10,
          drag: 1.3,
          size: 6 + Math.random() * 10,
          grow: 26,
          life: 0.5 + Math.random() * 0.55,
          alpha: 0.36,
          rgb,
        });
      }
    }
    function spawnCasing(slot) {
      const g = charGeom(slot);
      spawnPart({
        kind: 'casing',
        x: g.muzzle.x - g.dir * 12 * (g.s / 0.82),
        y: g.muzzle.y + 6,
        vx: -g.dir * (54 + Math.random() * 56),
        vy: -(160 + Math.random() * 80),
        g: 920,
        drag: 0.35,
        life: 1.35,
        size: Math.max(2.4, 3.4 * (g.s / 0.82)),
        rot: Math.random() * TAU,
        vr: (Math.random() < 0.5 ? -1 : 1) * (9 + Math.random() * 10),
        rgb: [255, 206, 120],
      });
    }
    function spawnFloatText(text, x, y, rgb, life = 0.7, size = 0) {
      spawnPart({
        kind: 'text',
        text,
        x,
        y,
        vy: -46,
        drag: 1.4,
        life,
        size: size || Math.max(18, L.charH * 0.15),
        rgb,
        weight: 900,
        additive: false,
      });
    }
    function spawnMuzzleSmoke(slot, misfire) {
      const g = charGeom(slot);
      const p = misfire ? g.ground : g.muzzle;
      spawnSmoke(p.x, p.y, misfire ? 4 : 6, [190, 160, 170], 0.8);
      spawnSparks(p.x, p.y, misfire ? 6 : 9, [[255, 220, 150], P_RGB[slot], [255, 244, 230]], 210);
    }
    function spawnImpact(slot) {
      const g = charGeom(slot);
      spawnSparks(g.chest.x, g.chest.y, 20, [[255, 214, 130], [255, 244, 230], P_RGB[slot]], 380);
      spawnRing(g.chest.x, g.chest.y, Math.max(46, L.charH * 0.28), 0.36, [255, 224, 160], 0.9);
      spawnDust(g.chest.x, g.chest.y, 5, { power: 0.6 });
    }

    // 角色几何锚点（世界坐标；与 drawGunslinger 的姿态坐标保持一致）
    function charGeom(slot) {
      const ch = L.chars[slot];
      const s = ch.s;
      return {
        ch,
        s,
        dir: ch.dir,
        muzzle: { x: ch.x + ch.dir * 150 * s, y: ch.feetY - 183 * s },
        chest: { x: ch.x - ch.dir * 4 * s, y: ch.feetY - 200 * s },
        hat: { x: ch.x + ch.dir * 8 * s, y: ch.feetY - 292 * s },
        head: { x: ch.x + ch.dir * 8 * s, y: ch.feetY - 262 * s },
        ground: { x: ch.x + ch.dir * 190 * s, y: ch.feetY + 4 * s },
      };
    }
    function clashPoint() {
      return { x: L.w * 0.5, y: L.feetY - L.charH * 0.58 };
    }

    function addShake(amount) {
      const a = S.reduced ? amount * 0.25 : amount;
      S.cam.shake = Math.max(S.cam.shake, a);
    }

    /* =====================================================================
     * 4. HUD / 无障碍播报
     * ===================================================================== */
    function lastText(slot) {
      const r = S.last;
      if (!r || typeof r !== 'object') return '上回合 · —';
      const rx = Array.isArray(r.reactionMs) ? r.reactionMs : [];
      const isDouble = !!(r.rule && r.rule.double);
      switch (r.outcome) {
        case 'shot':
          if (rx[slot] != null) return `上回合 · ${fmtMs(rx[slot])}${r.winner === slot ? ' · 胜' : ''}`;
          if (isDouble) return r.winner === slot ? '上回合 · 对手未完成双枪 · 胜' : '上回合 · 双枪未完成';
          return r.winner === slot ? '上回合 · 对手未开火 · 胜' : '上回合 · 没开火';
        case 'false-start': {
          const fs = Array.isArray(r.falseStart) ? r.falseStart : [];
          const bf = Array.isArray(r.beforeGoMs) ? r.beforeGoMs : [];
          if (fs[slot]) return `上回合 · 抢跑 提前${fmtMs(bf[slot])}`;
          return '上回合 · 对手抢跑 · 胜';
        }
        case 'simul':
          return `上回合 · ${fmtMs(rx[slot])} · 同时重赛`;
        case 'timeout':
          return isDouble ? '上回合 · 双枪超时 · 重赛' : '上回合 · 都超时 · 重赛';
        default:
          return '上回合 · —';
      }
    }
    function lastMood(slot) {
      const r = S.last;
      if (!r) return '';
      if (r.outcome === 'shot') return r.winner === slot ? 'is-good' : '';
      if (r.outcome === 'false-start') {
        const fs = Array.isArray(r.falseStart) ? r.falseStart : [];
        return fs[slot] ? 'is-bad' : 'is-good';
      }
      return '';
    }
    function hintText() {
      const rule = S.s2 ? S.rule : null;
      switch (S.phase) {
        case 'boot':
          return '准备就绪…';
        case 'intro':
          if (S.replay > 0) return '重赛 · 各就各位';
          return S.s2 && rule ? `${rule.name} · 等绿字「开火!」` : '各就各位 · 等绿字「开火!」';
        case 'ready':
          if (S.s2 && rule && rule.double) return '手放到枪上… 开火后要连按两次';
          if (S.s2 && rule && rule.silent) return '手放到枪上… 这局没有提示音';
          return '手放到枪上… 还没开始';
        case 'armed':
          if (S.s2 && rule && rule.double) return '别动！开火后连按两次';
          if (S.s2 && rule && rule.silent) return '别动！这局没有提示音';
          return '别动！提前按 = 抢跑判负';
        case 'go':
          if (S.s2 && rule && rule.double) return '连按两次！！';
          if (S.s2 && rule && rule.silent) return '开火！！只看绿字！';
          return '开火！！';
        case 'result': {
          const r = S.result;
          if (r && r.final) return '本场结束…';
          if (r && r.replayed) return '本回合重赛 · 准备';
          return '下一回合准备中…';
        }
        case 'over':
          return '本场结束 · 看结算';
        default:
          return '';
      }
    }
    function renderPips(slot, count, prevCount) {
      const total = Math.max(1, Math.min(9, S.s2 ? S.winPoints || 5 : S.winsToWin || 3));
      let html = '';
      for (let i = 0; i < total; i += 1) {
        const on = i < Math.min(count, total);
        const isNew = prevCount >= 0 && i >= prevCount && i < Math.min(count, total);
        html += `<span class="qd__pip${on ? ' is-on' : ''}${isNew ? ' is-new' : ''}"></span>`;
      }
      el.pips[slot].innerHTML = html;
      el.pips[slot].setAttribute(
        'aria-label',
        S.s2 ? `${names[slot]} 已得 ${count} 分` : `${names[slot]} 已赢 ${count} 回合`,
      );
    }
    function renderFocus(slot, count, prevCount) {
      const total = Math.max(1, Math.min(5, S.focusMax || 3));
      let html = '';
      for (let i = 0; i < total; i += 1) {
        const on = i < Math.min(count, total);
        const isNew = prevCount >= 0 && i >= prevCount && i < count;
        html += `<i class="${on ? 'is-on' : ''}${isNew ? ' is-new' : ''}"></i>`;
      }
      el.focus[slot].innerHTML = html;
      el.focus[slot].setAttribute('aria-label', `${names[slot]} 专注 ${count} / ${total}`);
    }
    let lastHint = '';
    let lastTag = '';
    let lastMeta = '';
    function updateHud() {
      if (S.destroyed) return;
      root.dataset.phase = S.phase;
      root.dataset.replay = String(S.replay || 0);
      root.dataset.mode = S.s2 ? 's2' : 'classic';
      root.classList.toggle('qd--s2', !!S.s2);
      const rtxt = String(S.round);
      if (el.round.textContent !== rtxt) el.round.textContent = rtxt;
      const mtxt = String(S.s2 ? S.totalRounds || 7 : S.maxRounds || 5);
      if (el.max.textContent !== mtxt) el.max.textContent = mtxt;
      let tag = `先赢 ${S.winsToWin || 3} 回合`;
      let decider = false;
      let meta = '';
      if (S.phase === 'over') {
        tag = '本场结束 · 看结算';
        if (S.s2) meta = `深水对决 · 先到 ${S.winPoints || 5} 分 · ${S.totalRounds || 7} 回合`;
      } else if (S.s2) {
        const rule = S.rule || { name: '深水对决', points: 1 };
        tag = `${rule.name} · ${rule.points} 分${S.replay > 0 ? ' · 重赛' : ''}`;
        decider = !!S.decider;
        meta = `先到 ${S.winPoints || 5} 分 · ${S.totalRounds || 7} 回合 · 赏金目标 ×4`;
      } else if (S.decider) {
        tag = '决胜局 · 闪电局';
        decider = true;
      } else if (S.replay > 0) {
        tag = `第 ${S.round} 回合 · 重赛`;
      }
      if (tag !== lastTag) {
        el.tag.textContent = tag;
        lastTag = tag;
      }
      el.tag.classList.toggle('is-decider', decider);
      if (el.meta) {
        if (meta !== lastMeta) {
          el.meta.textContent = meta;
          lastMeta = meta;
        }
        el.meta.hidden = !S.s2;
      }
      if (el.goals) el.goals.hidden = !S.s2;
      for (let slot = 0; slot < 2; slot += 1) {
        const count = Math.max(0, S.scores[slot] | 0);
        if (S.hudScores[slot] !== count) {
          const prev = S.hudScores[slot];
          renderPips(slot, count, prev);
          S.hudScores[slot] = count;
        }
        if (el.pts[slot]) {
          el.pts[slot].hidden = !S.s2;
          if (S.s2 && el.pts[slot].textContent !== String(count)) el.pts[slot].textContent = String(count);
        }
        if (el.res[slot]) el.res[slot].hidden = !S.s2;
        if (S.s2) {
          const f = Math.max(0, Math.min(S.focusMax || 3, S.focus[slot] | 0));
          if (S.hudFocus[slot] !== f) {
            renderFocus(slot, f, S.hudFocus[slot]);
            S.hudFocus[slot] = f;
          }
          const steadyOn = !!S.steady[slot];
          if (el.steady[slot]) {
            el.steady[slot].hidden = !steadyOn;
            el.steady[slot].setAttribute('aria-label', steadyOn ? `${names[slot]} 稳手生效中` : '');
          }
          S.hudSteady[slot] = steadyOn;
        }
        const txt = lastText(slot);
        if (el.last[slot].textContent !== txt) el.last[slot].textContent = txt;
        const mood = lastMood(slot);
        el.last[slot].classList.toggle('is-good', mood === 'is-good');
        el.last[slot].classList.toggle('is-bad', mood === 'is-bad');
      }
      if (el.focusBtn) {
        const canFocus = !!(
          S.s2 &&
          (S.phase === 'ready' || S.phase === 'armed') &&
          (S.focus[mySlot] | 0) >= (S.focusCost || 2) &&
          !S.steady[mySlot]
        );
        el.focusBtn.hidden = !canFocus;
        el.focusBtn.disabled = !canFocus;
      }
      const hint = hintText();
      if (hint !== lastHint) {
        el.hint.textContent = hint;
        lastHint = hint;
      }
    }
    function announce(text) {
      if (!text || S.destroyed) return;
      if (el.live.textContent !== text) el.live.textContent = text;
    }

    /* =====================================================================
     * 5. 阶段状态机（表现层镜像；权威在服务器）
     * ===================================================================== */
    function freshAttempt() {
      return { sent: false, fired: [null, null], misfire: null, taps: 0, shieldLocalUsed: false };
    }
    function handlePhaseEnter(phase, now, opts) {
      if (phase === 'intro') {
        clearCues();
        S.parts.length = 0;
        S.feints.length = 0;
        S.feintSign = null;
        S.result = null;
        S.cine = null;
        S.hit = null;
        S.hatFly = null;
        S.hatOff = [false, false];
        S.pose = ['idle', 'idle'];
        S.fireFx = [null, null];
        S.misfireFx = null;
        S.attempt = freshAttempt();
        S.heartPulse = 0;
        S.pipNew = [false, false];
        sfx('whoosh', { gain: 0.38, rate: 0.82 });
        cue(now + 90, () => {
          sfx('tick', { gain: 0.3, rate: 0.85 });
          spawnDust(L.w * 0.5, L.horizon + S.h * 0.02, 6, { power: 0.5 });
        });
        announce(
          S.replay > 0
            ? `重赛，第 ${S.round} 回合`
            : `第 ${S.round} 回合，${S.s2 && S.rule ? S.rule.name : S.decider ? '决胜局，闪电局' : '各就各位'}`,
        );
      } else if (phase === 'ready') {
        S.attempt = freshAttempt();
        S.fireFx = [null, null];
        S.misfireFx = null;
        S.feints.length = 0;
        S.feintSign = null;
        S.pose = ['idle', 'idle'];
        S.hit = null;
        S.hatFly = null;
        S.heartPulse = 0;
        sfx('tick', { gain: 0.44, rate: 0.95 });
        announce(S.s2 && S.rule ? `准备，${S.rule.name}` : '准备');
      } else if (phase === 'armed') {
        S.attempt = freshAttempt();
        S.fireFx = [null, null];
        S.misfireFx = null;
        S.feints.length = 0;
        S.feintSign = null;
        S.hit = null;
        S.hatFly = null;
        S.hatOff = [false, false];
        S.pose = ['tense', 'tense'];
        S.heartNext = 260;
        S.heartPulse = 0;
        sfx('whoosh', { gain: 0.4, rate: 0.72 });
        announce(S.s2 && S.rule ? `别动，${S.rule.name}，等待开火信号` : '别动，等待开火信号');
      } else if (phase === 'go') {
        S.goAt = Number.isFinite(opts?.at) ? opts.at : Date.now();
        S.attempt.taps = 0;
        if (S.attempt.misfire == null) S.pose = ['tense', 'tense'];
        S.feints.length = 0;
        S.feintSign = null;
        const silent = !!(S.s2 && S.rule && S.rule.silent);
        // 静音局：不播 GO 提示音（真信号只有绿字「开火!」+ 绿光/闪电）；其它局用独特 ui-go 提示音。
        S.flash = { rgb: [214, 255, 172], alpha: silent ? 0.62 : 0.55, at: now, dur: silent ? 340 : 300 };
        addShake(8);
        if (!silent) {
          sfx('ui-go', { gain: 0.95 });
          sfx('whoosh', { gain: 0.46, rate: 1.75 });
        } else {
          sfx('tick', { gain: 0.4, rate: 1.35 });
        }
        const cp = clashPoint();
        spawnRing(cp.x, L.feetY, Math.max(120, L.w * 0.22), 0.45, [190, 255, 130], 0.55);
        spawnDust(L.w * 0.5, L.feetY + 6, 8, { power: 0.9, spread: L.w * 0.3 });
        announce('开火！');
      } else if (phase === 'result') {
        startResultCinematic(opts.result, now);
      }
    }

    function enterPhase(phase, round, replay, now, opts = {}) {
      const key = `${round}:${replay}:${phase}`;
      if (S.phase === phase && S.key === key) {
        if (Number.isFinite(opts.phaseMs) && opts.phaseMs > 0) S.phaseDur = opts.phaseMs;
        return false;
      }
      const phaseT = Number.isFinite(opts.phaseT) ? Math.max(0, opts.phaseT) : 0;
      S.phase = phase;
      S.round = round;
      S.replay = replay;
      S.key = key;
      S.phaseStart = now - phaseT;
      S.phaseT = phaseT;
      S.phaseDur = Number.isFinite(opts.phaseMs) ? opts.phaseMs : 0;
      S.snapAt = now;
      handlePhaseEnter(phase, now, opts);
      updateHud();
      return true;
    }

    function enterResult(result, now, opts = {}) {
      if (!result || typeof result !== 'object') return false;
      const round = Number.isFinite(result.round) ? result.round : S.round;
      const replay = Number.isFinite(result.replay) ? result.replay : S.replay;
      const key = `${round}:${replay}:result`;
      if (S.phase === 'result' && S.key === key) {
        // 同一回合结果（可能事件与快照各来一次）：合并更完整数据，不重复演出
        S.result = { ...S.result, ...result };
        S.last = S.result;
        if (S.s2) syncResourcesFromResult(S.result);
        updateHud();
        return false;
      }
      if (S.phase === 'over') return false;
      const phaseT = Number.isFinite(opts.phaseT) ? Math.max(0, opts.phaseT) : 0;
      S.phase = 'result';
      S.round = round;
      S.replay = replay;
      S.key = key;
      S.phaseStart = now - phaseT;
      S.phaseT = phaseT;
      S.phaseDur = Number.isFinite(result.resultMs) ? result.resultMs : 2500;
      S.snapAt = now;
      S.result = result;
      S.last = result;
      if (Array.isArray(result.scores) && result.scores.length === 2) {
        S.scores = [Math.max(0, result.scores[0] | 0), Math.max(0, result.scores[1] | 0)];
      }
      if (typeof result.decider === 'boolean') S.decider = result.decider;
      S.replay = replay;
      if (S.s2) syncResourcesFromResult(result);
      handlePhaseEnter('result', now, { result });
      updateHud();
      return true;
    }

    // 把结果里的专注/赏金同步到本地 HUD 状态（s2）
    function syncResourcesFromResult(r) {
      if (!S.s2 || !r || typeof r !== 'object') return;
      if (Array.isArray(r.focusAfter)) {
        S.focus = [Math.max(0, r.focusAfter[0] | 0), Math.max(0, r.focusAfter[1] | 0)];
      }
      if (Array.isArray(r.steady)) S.steady = [!!r.steady[0], !!r.steady[1]];
      else if (r.outcome) S.steady = [false, false];
      if (Array.isArray(r.bountyEarned)) {
        for (let s = 0; s < 2; s += 1) {
          const key = s === 0 ? 'p1' : 'p2';
          if (!Array.isArray(S.bounties[key])) S.bounties[key] = [];
          const arr = Array.isArray(r.bountyEarned[s]) ? r.bountyEarned[s] : [];
          for (const id of arr) {
            if (typeof id === 'string' && !S.bounties[key].includes(id)) S.bounties[key].push(id);
          }
        }
      }
    }

    // 稳手按钮 / F 键：花 2 专注开稳手（服务器裁决）
    function sendFocus() {
      if (S.destroyed || !S.s2) return false;
      if (S.phase !== 'ready' && S.phase !== 'armed') return false;
      const now = perfNow();
      if (now - S.focusPressAt < 450) return false;
      if ((S.focus[mySlot] | 0) < (S.focusCost || 2) || S.steady[mySlot]) return false;
      S.focusPressAt = now;
      try {
        ctx.net?.sendInput?.({ type: 'focus' });
      } catch (_) {
        /* ignore */
      }
      try {
        audio.unlock?.();
      } catch (_) {
        /* ignore */
      }
      // 本地轻反馈（声音/浮字由服务器 focus 事件确认后再播）
      return true;
    }

    function enterOver(now) {
      if (S.overTriggered) {
        if (S.phase !== 'over') {
          S.phase = 'over';
          S.key = 'over';
          S.phaseStart = now;
          updateHud();
        }
        return;
      }
      S.overTriggered = true;
      clearCues();
      S.feints.length = 0;
      S.feintSign = null;
      S.phase = 'over';
      S.key = 'over';
      S.phaseStart = now;
      S.overAt = now;
      S.phaseT = 0;
      S.phaseDur = 0;
      S.phase = 'over';
      const winner = S.over && (S.over.winner === 0 || S.over.winner === 1) ? S.over.winner : null;
      S.pose = [winner === 1 ? 'lose' : 'win', winner === 0 ? 'lose' : 'win'];
      if (winner == null) S.pose = ['win', 'win'];
      S.heartPulse = 0;
      addShake(5);
      sfx('whoosh', { gain: 0.5, rate: 1.1 });
      const won = winner === mySlot;
      cue(now + 130, () => {
        sfx(won ? 'perfect' : 'fail', { gain: won ? 0.55 : 0.38 });
      });
      announce(winner == null ? '本场结束' : `${names[winner]} 获胜，本场结束`);
      updateHud();
    }

    function startResultCinematic(r, now) {
      if (!r || typeof r !== 'object') return;
      S.resultAt = now;
      S.hit = null;
      S.hatFly = null;
      S.cine = null;
      clearCues();
      if (S.s2) {
        syncResourcesFromResult(r);
        updateHud();
      }
      const outcome = r.outcome;
      const rule = r.rule || null;
      const isDouble = !!(rule && rule.double);
      if (outcome === 'shot') {
        const w = r.winner === 1 ? 1 : 0;
        const l = 1 - w;
        S.cine = {
          kind: 'shot',
          winner: w,
          loser: l,
          impactAt: now + 175,
          tracerStart: now + 20,
          tracerEnd: now + 175,
        };
        S.pose[w] = S.fireFx[w] != null ? 'shoot' : 'tense';
        S.pose[l] = r.reactionMs && r.reactionMs[l] != null ? S.pose[l] : 'tense';
        const fireIfNeeded = (slot, delay, gain) => {
          if (S.fireFx[slot] != null) return;
          cue(now + delay, (t) => triggerShotFx(slot, t, { gain }));
        };
        fireIfNeeded(w, 12, 1);
        if (r.reactionMs && r.reactionMs[l] != null) fireIfNeeded(l, 46, 0.82);
        else if (isDouble && Array.isArray(r.tapCounts) && r.tapCounts[l] > 0) fireIfNeeded(l, 40, 0.7);
        cue(now + 175, (t) => {
          S.hit = { slot: l, at: t };
          S.hitAt = t;
          S.hatOff[l] = true;
          const g = charGeom(l);
          S.hatFly = { slot: l, at: t, x0: g.hat.x, y0: g.hat.y };
          S.pose[l] = 'hit';
          S.pose[w] = 'shoot';
          addShake(15);
          S.flash = { rgb: [255, 240, 214], alpha: 0.28, at: t, dur: 280 };
          sfx('hit', { gain: 0.68, pan: panOf(l) });
          sfx('ricochet', { gain: 0.58, pan: panOf(l), delay: 0.06 });
          spawnImpact(l);
          spawnDust(L.feetY, L.feetY + 4, 4, { power: 0.4 });
        });
        cue(now + 660, () => {
          if (S.pose[w] === 'shoot') S.pose[w] = 'win';
        });
        cue(now + 280, () => addShake(4));
        announce(
          isDouble
            ? `${names[w]} 完成双枪，${fmtMs(r.reactionMs ? r.reactionMs[w] : null)}。${r.final ? '比赛结束。' : ''}`
            : `${names[w]} 先拔枪，反应 ${fmtMs(r.reactionMs ? r.reactionMs[w] : null)}。${r.final ? '比赛结束。' : ''}`,
        );
      } else if (outcome === 'false-start') {
        const f = r.loser === 1 ? 1 : 0;
        const w = 1 - f;
        S.cine = { kind: 'false', f, w };
        if (S.misfireFx == null || S.misfireFx.slot !== f) {
          cue(now + 22, (t) => triggerMisfireFx(f, t));
        }
        S.pose[f] = 'misfire';
        cue(now + 70, () => {
          S.pose[w] = 'win';
        });
        cue(now + 360, () => {
          if (S.pose[f] === 'misfire') S.pose[f] = 'lose';
        });
        S.flash = { rgb: [255, 82, 62], alpha: 0.34, at: now, dur: 340 };
        addShake(7);
        cue(now + 120, () => sfx('fail', { gain: 0.5, pan: panOf(f) }));
        cue(now + 240, () => {
          const g = charGeom(w);
          spawnSparks(g.chest.x, g.chest.y - L.charH * 0.12, 8, [[255, 214, 130], [255, 244, 230]], 150);
        });
        announce(`${names[f]} 抢跑，${names[w]} 赢下这一回合。${r.final ? '比赛结束。' : ''}`);
      } else if (outcome === 'simul') {
        S.cine = { kind: 'simul', clashAt: now + 150 };
        for (let s = 0; s < 2; s += 1) {
          if (S.fireFx[s] == null) {
            cue(now + 12 + s * 16, (t) => triggerShotFx(s, t, { gain: 0.9 }));
          }
        }
        S.pose[0] = 'shoot';
        S.pose[1] = 'shoot';
        cue(now + 150, (t) => {
          addShake(8);
          S.flash = { rgb: [255, 206, 128], alpha: 0.22, at: t, dur: 240 };
          sfx('ricochet', { gain: 0.62 });
          const p = clashPoint();
          spawnSparks(p.x, p.y, 18, [[255, 214, 130], [255, 244, 230], [255, 165, 71]], 300);
          spawnRing(p.x, p.y, Math.max(80, L.charH * 0.4), 0.36, [255, 214, 150], 0.85);
        });
        cue(now + 640, () => {
          S.pose[0] = 'idle';
          S.pose[1] = 'idle';
        });
        announce('同时拔枪，本回合重赛。');
      } else {
        S.cine = { kind: 'timeout' };
        S.pose[0] = 'lose';
        S.pose[1] = 'lose';
        if (isDouble && Array.isArray(r.tapCounts)) {
          // 双枪超时：点过一发的人也把那一枪演出来（未完成）
          for (let s = 0; s < 2; s += 1) {
            if (r.tapCounts[s] > 0 && S.fireFx[s] == null) {
              cue(now + 18 + s * 14, (t) => triggerShotFx(s, t, { gain: 0.72 }));
            }
          }
        }
        cue(now + 100, (t) => {
          sfx('whoosh', { gain: 0.62, rate: 0.76 });
          sfx('fail', { gain: 0.32, rate: 0.8 });
          S.feints.push({ id: `ambient-tumble-${t}`, kind: 'tumbleweed', start: t, dur: 1500, ambient: true });
          spawnDust(L.w * 0.3, L.horizon + S.h * 0.22, 6, { power: 0.7 });
        });
        announce(isDouble ? '双枪都没完成，本回合重赛。' : '双方超时，本回合重赛。');
      }
    }

    function triggerShotFx(slot, now, opts = {}) {
      const gain = opts.gain == null ? 1 : opts.gain;
      S.fireFx[slot] = now;
      S.pose[slot] = 'shoot';
      addShake(7.5);
      sfx('gunshot', {
        gain: 0.96 * gain,
        pan: panOf(slot),
        rate: 0.97 + Math.random() * 0.06,
      });
      if (L) {
        const g = charGeom(slot);
        spawnMuzzleSmoke(slot, false);
        spawnCasing(slot);
        spawnRing(g.muzzle.x, g.muzzle.y, Math.max(38, L.charH * 0.16), 0.2, P_RGB[slot], 0.8);
        spawnSparks(g.muzzle.x, g.muzzle.y, 8, [[255, 220, 150], [255, 244, 230], P_RGB[slot]], 240);
      }
    }

    function triggerMisfireFx(slot, now) {
      S.misfireFx = { slot, at: now };
      S.pose[slot] = 'misfire';
      S.fireFx[slot] = null;
      addShake(6.5);
      sfx('gunshot', { gain: 0.64, pan: panOf(slot), rate: 1.15 });
      sfx('alarm', { gain: 0.42, pan: panOf(slot), delay: 0.04 });
      if (L) {
        const g = charGeom(slot);
        spawnMuzzleSmoke(slot, true);
        spawnDust(g.ground.x, L.feetY + 2, 10, { power: 1.15, spread: 46 });
        spawnCasing(slot);
        spawnRing(g.ground.x, L.feetY, Math.max(44, L.charH * 0.18), 0.26, [255, 140, 110], 0.8);
        spawnFloatText('走火!', g.head.x, g.head.y - L.charH * 0.22, [255, 120, 96], 0.55);
      }
    }

    /* =====================================================================
     * 6. 假动作（服务端事件 → 本地视觉/音效；绝不使用绿色或“开火”字样）
     * ===================================================================== */
    function triggerFeint(evt) {
      if (!evt || typeof evt !== 'object' || S.destroyed) return;
      const id = evt.id != null ? String(evt.id) : '';
      if (id && S.seenFeints.has(id)) return;
      if (S.phase !== 'armed') return; // 只在蓄势期演出；其余阶段一律忽略（防止迟到事件干扰）
      const kind = ['crow', 'tumbleweed', 'sign', 'whistle'].indexOf(evt.kind) >= 0 ? evt.kind : 'sign';
      const dur = clamp(Number(evt.dur) || 520, 260, 1500);
      if (id) S.seenFeints.add(id);
      const now = perfNow();
      S.feints.push({ id, kind, start: now, dur });
      if (kind === 'sign') S.feintSign = { start: now, dur };
      if (kind === 'crow') {
        sfx('feint', { gain: 0.55, rate: 0.86, pan: -0.45 });
        sfx('whoosh', { gain: 0.36, rate: 1.18, pan: -0.35 });
      } else if (kind === 'tumbleweed') {
        sfx('feint', { gain: 0.5, rate: 1.02, pan: 0.2 });
        sfx('whoosh', { gain: 0.42, rate: 0.68, pan: 0.15 });
      } else if (kind === 'sign') {
        sfx('feint', { gain: 0.58, rate: 1.16, pan: -0.3 });
        sfx('tick', { gain: 0.22, rate: 1.4, pan: -0.3, delay: 0.09 });
      } else {
        sfx('feint', { gain: 0.56, rate: 1.42, pan: 0.5 });
        sfx('whoosh', { gain: 0.32, rate: 1.5, pan: 0.45 });
      }
      if (kind === 'tumbleweed') {
        spawnDust(L.w * (Math.random() < 0.5 ? 0.2 : 0.8), L.horizon + S.h * 0.21, 5, { power: 0.7 });
      }
    }

    /* =====================================================================
     * 7. 输入（只在 armed / go 生效；其余阶段一律忽略）
     * ===================================================================== */
    function stageVisible() {
      if (S.destroyed || !root.isConnected) return false;
      const r = root.getBoundingClientRect();
      return r.width > 24 && r.height > 24;
    }
    function localShieldBlock(now) {
      S.flash = { rgb: [255, 214, 130], alpha: 0.22, at: now, dur: 280 };
      addShake(3.5);
      sfx('ui-error', { gain: 0.28, rate: 0.72 });
      sfx('whoosh', { gain: 0.36, rate: 0.8 });
      if (L) {
        const g = charGeom(mySlot);
        spawnRing(g.chest.x, g.chest.y, Math.max(60, L.charH * 0.32), 0.38, [255, 214, 130], 0.9);
        spawnSparks(g.head.x, g.head.y - L.charH * 0.18, 8, [[255, 226, 170], [255, 244, 230]], 160);
        spawnFloatText('稳手!', g.head.x, g.head.y - L.charH * 0.28, [255, 214, 130], 0.55);
      }
      updateHud();
    }
    function tryFire() {
      if (S.destroyed) return false;
      if (S.phase !== 'armed' && S.phase !== 'go') return false;
      if (!stageVisible()) return false;
      const now = perfNow();
      const sendShoot = () => {
        try {
          ctx.net?.sendInput?.({ type: 'shoot' });
        } catch (_) {
          /* 发送失败：仍然展示本地演出，结果以服务器为准 */
        }
        try {
          audio.unlock?.();
        } catch (_) {
          /* ignore */
        }
      };
      if (S.phase === 'armed') {
        if (S.s2) {
          const shielded = !!S.steady[mySlot] && !S.attempt.shieldLocalUsed;
          if (!shielded && S.attempt.sent) return false;
          if (shielded) {
            // 稳手在身：这一下被挡下（不发子弹、不算抢跑、回合继续）；服务器裁决
            S.attempt.shieldLocalUsed = true;
            S.attempt.sent = false;
            sendShoot();
            localShieldBlock(now);
            return true;
          }
          S.attempt.sent = true;
          sendShoot();
          S.attempt.misfire = mySlot;
          S.attempt.fired[mySlot] = null;
          triggerMisfireFx(mySlot, now);
          S.flash = { rgb: [255, 76, 56], alpha: 0.3, at: now, dur: 260 };
          addShake(6);
          updateHud();
          return true;
        }
        if (S.attempt.sent) return false;
        S.attempt.sent = true;
        sendShoot();
        // 抢跑：本地先给走火反馈；判负由服务器广播
        S.attempt.misfire = mySlot;
        S.attempt.fired[mySlot] = null;
        triggerMisfireFx(mySlot, now);
        S.flash = { rgb: [255, 76, 56], alpha: 0.3, at: now, dur: 260 };
        addShake(6);
        updateHud();
        return true;
      }
      // go 阶段
      const doubleNow = !!(S.s2 && S.rule && S.rule.double);
      if (doubleNow) {
        // 双枪局：每次按键都发送（服务器把 0.5s 内的连续两发算完成）；本地每下都有枪口焰/枪声
        if (S.attempt.taps >= 8) return false;
        S.attempt.taps += 1;
        sendShoot();
        S.attempt.fired[mySlot] = now;
        triggerShotFx(mySlot, now, { gain: 1 });
        S.flash = { rgb: [255, 232, 190], alpha: 0.08, at: now, dur: 120 };
        updateHud();
        return true;
      }
      if (S.attempt.sent) return false;
      S.attempt.sent = true;
      sendShoot();
      S.attempt.fired[mySlot] = now;
      triggerShotFx(mySlot, now, { gain: 1 });
      S.flash = { rgb: [255, 232, 190], alpha: 0.1, at: now, dur: 140 };
      updateHud();
      return true;
    }
    function isInteractiveTarget(t) {
      if (!t || t === window || t === document || t === document.body) return false;
      if (typeof t.closest !== 'function') return false;
      return !!t.closest('button, a, input, textarea, select, summary, [contenteditable], [role="button"], .qd-ui');
    }
    function isTypingTarget(t) {
      if (!t || t === window || t === document || t === document.body) return false;
      if (typeof t.closest !== 'function') return false;
      return !!t.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"]');
    }
    function overlayOpen() {
      try {
        if (document.body && document.body.classList.contains('modal-open')) return true;
        const modal = document.getElementById('modal');
        if (modal && modal.hidden === false) return true;
        const resultLayer = document.getElementById('result-layer');
        if (resultLayer && resultLayer.hidden === false) return true;
      } catch (_) {
        /* ignore */
      }
      return false;
    }
    function onPointerDown(e) {
      if (S.destroyed || !e) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      const t = e.target;
      if (t && t !== root && !root.contains(t)) return;
      if (isInteractiveTarget(t)) return;
      const handled = tryFire();
      if (handled) {
        e.preventDefault();
      } else if (S.phase === 'armed' || S.phase === 'go') {
        // 本回合已按过：吞掉事件，避免触发下面的链接/页面行为
        e.preventDefault();
      }
    }
    function onContextMenu(e) {
      if (!S.destroyed) e.preventDefault();
    }
    function onKeyDown(e) {
      if (S.destroyed || !e || e.defaultPrevented || e.repeat) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const code = e.code || '';
      const key = e.key || '';
      if (isTypingTarget(e.target)) return;
      // 规则弹窗/结算层打开时不抢键，让弹窗自己的按钮/关闭逻辑工作
      if (overlayOpen()) return;
      if (!stageVisible()) return;
      // F = 稳手（Season 2：消耗 2 专注，本回合挡下一次 armed 开火）
      if (code === 'KeyF' && S.s2) {
        if (S.phase === 'ready' || S.phase === 'armed') {
          e.preventDefault();
          sendFocus();
        }
        return;
      }
      // 焦点在「稳手」按钮上时，空格/回车交给按钮本身（键盘也能开稳手）
      try {
        if (e.target && typeof e.target.closest === 'function' && e.target.closest('[data-focus-btn]')) return;
      } catch (_) {
        /* ignore */
      }
      const isFire =
        code === 'Space' || code === 'Enter' || code === 'NumpadEnter' || key === ' ' || key === 'Enter' || key === 'Spacebar';
      if (!isFire) return;
      if (S.phase !== 'armed' && S.phase !== 'go') return;
      e.preventDefault();
      if (typeof e.stopPropagation === 'function') e.stopPropagation();
      // 若焦点还停在某个按钮上（例如刚关掉「规则」），空格/回车应算拔枪，不能再次触发那个按钮
      try {
        const ae = document.activeElement;
        if (ae && ae !== document.body && typeof ae.blur === 'function' && typeof ae.closest === 'function') {
          if (ae.closest('button, a, [role="button"], summary')) ae.blur();
        }
      } catch (_) {
        /* ignore */
      }
      tryFire();
    }
    root.addEventListener('pointerdown', onPointerDown);
    root.addEventListener('contextmenu', onContextMenu);
    window.addEventListener('keydown', onKeyDown, false);
    if (el.focusBtn) {
      el.focusBtn.addEventListener('click', (e) => {
        e.preventDefault();
        sendFocus();
        try {
          el.focusBtn.blur();
        } catch (_) {
          /* ignore */
        }
      });
    }

    /* =====================================================================
     * 8. 绘制：镜头 / 背景 / 角色 / 假动作 / 枪火 / 粒子
     * ===================================================================== */
    let noisePattern = null;

    function applyCamera(c) {
      const cam = S.cam;
      c.translate(S.w / 2 + cam.sx, S.h / 2 + cam.sy);
      c.scale(cam.zoom, cam.zoom);
      c.translate(-cam.fx, -cam.fy);
    }

    function drawSkyDynamic(c, now) {
      const w = L.w;
      const h = L.h;
      const sun = L.sun;
      // 闪烁星
      c.save();
      c.globalCompositeOperation = 'lighter';
      for (const st of S.stars) {
        const a = 0.22 + 0.5 * (0.5 + 0.5 * Math.sin(now * 0.001 * st.sp + st.ph));
        c.fillStyle = `rgba(255,244,230,${a})`;
        c.beginPath();
        c.arc(st.x, st.y, st.r, 0, TAU);
        c.fill();
      }
      // 落日呼吸光晕（心跳 / GO 时更亮）
      let pulse = 0;
      if (S.phase === 'armed') pulse = 0.3 + 0.5 * S.heartPulse;
      else if (S.phase === 'go') pulse = 0.7;
      else if (S.phase === 'result' && S.cine && S.cine.kind === 'shot') pulse = 0.45;
      else if (S.phase === 'over') pulse = 0.5;
      const gl = c.createRadialGradient(sun.x, sun.y, sun.r * 0.3, sun.x, sun.y, sun.r * 3.1);
      gl.addColorStop(0, `rgba(255,170,90,${0.1 + 0.16 * pulse})`);
      gl.addColorStop(0.55, `rgba(255,96,64,${0.04 + 0.08 * pulse})`);
      gl.addColorStop(1, 'rgba(255,80,60,0)');
      c.fillStyle = gl;
      c.fillRect(0, 0, w, L.horizon + 2);
      // 火星 / 萤火（从地平线升起）
      for (let i = 0; i < 12; i += 1) {
        const seed = i * 7.13;
        const speed = 0.012 + hash(seed) * 0.022;
        const drift = (now * 0.001 * speed + hash(seed + 3)) % 1;
        const x = sun.x + (hash(seed + 5) - 0.5) * w * 0.72 + Math.sin(now * 0.0008 + i) * 16;
        const y = L.feetY + h * 0.12 - drift * (h * 0.5);
        const a = Math.sin(drift * Math.PI) * (0.35 + 0.3 * hash(seed + 9));
        c.fillStyle = `rgba(255,190,110,${a})`;
        c.beginPath();
        c.arc(x, y, 1.2 + hash(seed + 11) * 1.6, 0, TAU);
        c.fill();
      }
      c.restore();
    }

    function drawMotes(c, now) {
      c.save();
      for (const m of S.motes) {
        const a = m.a * (0.55 + 0.45 * Math.sin(now * 0.001 * m.sp + m.ph));
        c.fillStyle = `rgba(255,214,170,${clamp(a, 0, 1)})`;
        c.beginPath();
        c.arc(m.x, m.y, m.r, 0, TAU);
        c.fill();
      }
      c.restore();
    }

    function drawWind(c, now) {
      const w = L.w;
      const h = L.h;
      let strength = 0;
      if (S.phase === 'armed') strength = 0.7 + 0.5 * S.heartPulse;
      else if (S.phase === 'go') strength = 1.3;
      else if (S.phase === 'result') strength = 0.65;
      else if (S.phase === 'over') strength = 0.5;
      else strength = 0.35;
      const count = S.reduced ? 5 : 11;
      c.save();
      c.lineCap = 'round';
      for (let i = 0; i < count; i += 1) {
        const span = 1.5;
        const t = ((now * 0.001 * (0.07 + hash(i * 3.1) * 0.16) * (0.6 + strength) + hash(i * 9.7)) % span) / span;
        const x = (t * 1.35 - 0.2) * w;
        const y = L.horizon + (0.06 + hash(i * 5.3) * 0.86) * (h - L.horizon);
        const len = (26 + hash(i * 7.9) * 96) * (0.7 + strength * 0.5);
        const alpha = (0.05 + 0.08 * hash(i * 1.7)) * strength;
        const grad = c.createLinearGradient(x, y, x + len, y - len * 0.08);
        grad.addColorStop(0, 'rgba(255,214,180,0)');
        grad.addColorStop(0.5, `rgba(255,214,180,${alpha})`);
        grad.addColorStop(1, 'rgba(255,214,180,0)');
        c.strokeStyle = grad;
        c.lineWidth = 1 + hash(i + 2) * 1.7;
        c.beginPath();
        c.moveTo(x, y);
        c.quadraticCurveTo(x + len * 0.5, y - 5, x + len, y - len * 0.08);
        c.stroke();
      }
      c.restore();
    }

    /* ----------------------------- 假动作视觉 ----------------------------- */
    function drawFeintsBack(c, now) {
      for (const f of S.feints) {
        const elapsed = now - f.start;
        if (elapsed < 0 || elapsed > f.dur) continue;
        const p = clamp(elapsed / f.dur);
        if (f.kind === 'sign') drawFeintSign(c, elapsed, f.dur, p, f);
        else if (f.kind === 'crow') drawFeintCrow(c, elapsed, f.dur, p, f);
        else if (f.kind === 'whistle') drawFeintWhistle(c, elapsed, f.dur, p, f);
      }
    }

    function drawFeintsFront(c, now) {
      for (const f of S.feints) {
        const elapsed = now - f.start;
        if (elapsed < 0 || elapsed > f.dur) continue;
        const p = clamp(elapsed / f.dur);
        if (f.kind === 'tumbleweed') drawFeintTumbleweed(c, elapsed, f.dur, p, f);
      }
    }

    function drawFeintSign(c, elapsed, dur, p, f) {
      const w = L.w;
      const h = L.h;
      const sw = clamp(w * 0.2, 112, 232);
      const sh = sw * 0.38;
      const cx = w * (L.portrait ? 0.27 : 0.28);
      const cy = h * (L.portrait ? 0.165 : 0.2);
      const appear = easeOutBack(clamp(elapsed / 150));
      const fade = 1 - clamp((elapsed - (dur - 110)) / 110);
      // 闪烁：大部分时间亮，偶尔断一下（像接触不良的霓虹灯牌）
      const flick = Math.sin(elapsed * 0.09) > -0.62 ? 1 : 0.18;
      const alpha = clamp(appear) * fade * flick;
      if (alpha <= 0.02) return;
      c.save();
      c.translate(cx, cy);
      c.scale(lerp(0.82, 1, clamp(appear)), lerp(0.82, 1, clamp(appear)));
      // 发光
      c.save();
      c.globalCompositeOperation = 'lighter';
      const gl = c.createRadialGradient(0, 0, sh * 0.2, 0, 0, sw * 0.95);
      gl.addColorStop(0, `rgba(255,80,54,${0.36 * alpha})`);
      gl.addColorStop(0.5, `rgba(255,70,50,${0.16 * alpha})`);
      gl.addColorStop(1, 'rgba(255,60,40,0)');
      c.fillStyle = gl;
      c.fillRect(-sw, -sw * 0.8, sw * 2, sw * 1.6);
      c.restore();
      // 吊链
      c.strokeStyle = `rgba(255,170,140,${0.42 * alpha})`;
      c.lineWidth = 1.4;
      c.beginPath();
      c.moveTo(-sw * 0.32, -sh / 2);
      c.lineTo(-sw * 0.36, -cy - 4);
      c.moveTo(sw * 0.32, -sh / 2);
      c.lineTo(sw * 0.36, -cy - 4);
      c.stroke();
      // 灯牌板
      c.fillStyle = `rgba(30,8,12,${0.9 * alpha})`;
      rr(c, -sw / 2, -sh / 2, sw, sh, sh * 0.16);
      c.fill();
      c.strokeStyle = `rgba(255,106,78,${0.9 * alpha})`;
      c.lineWidth = Math.max(2, sh * 0.07);
      rr(c, -sw / 2, -sh / 2, sw, sh, sh * 0.16);
      c.stroke();
      // 红色「别动!!」——假动作专用，绝不用绿色/开火
      const ts = sh * 0.62;
      c.font = `900 ${ts}px ${FONT}`;
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      c.lineJoin = 'round';
      c.lineWidth = Math.max(3, ts * 0.1);
      c.strokeStyle = `rgba(40,6,10,${alpha})`;
      c.strokeText('别动!!', 0, ts * 0.04);
      c.save();
      c.shadowColor = `rgba(255,70,50,${0.95 * alpha})`;
      c.shadowBlur = ts * 0.5;
      c.fillStyle = `rgba(255,96,72,${alpha})`;
      c.fillText('别动!!', 0, ts * 0.04);
      c.restore();
      c.fillStyle = `rgba(255,214,200,${0.85 * alpha})`;
      c.fillText('别动!!', 0, ts * 0.04);
      // 灯牌内的火花点
      c.fillStyle = `rgba(255,220,180,${0.7 * alpha * flick})`;
      c.beginPath();
      c.arc(-sw * 0.4, -sh * 0.32, Math.max(1.4, sh * 0.045), 0, TAU);
      c.arc(sw * 0.4, -sh * 0.32, Math.max(1.4, sh * 0.045), 0, TAU);
      c.fill();
      c.restore();
    }

    function drawFeintCrow(c, elapsed, dur, p, f) {
      const w = L.w;
      const h = L.h;
      const dir = hash((f.id || 'crow').length * 3.1 + 1.7) < 0.5 ? 1 : -1;
      const x = dir > 0 ? lerp(-0.12 * w, 1.12 * w, p) : lerp(1.12 * w, -0.12 * w, p);
      const baseY = L.horizon - h * (0.35 + 0.1 * hash((f.id || 'c').length * 5.3));
      const y = baseY + Math.sin(p * Math.PI * 2) * h * 0.022;
      const span = clamp(w * 0.13, 96, 176);
      const flap = Math.sin(elapsed * 0.028);
      const fade = clamp(elapsed / 80) * (1 - clamp((elapsed - (dur - 90)) / 90));
      c.save();
      c.translate(x, y);
      c.scale(dir, 1);
      c.globalAlpha = fade;
      // 背后红霞光晕，让黑乌鸦在夜空里也醒目
      c.save();
      c.globalCompositeOperation = 'lighter';
      const halo = c.createRadialGradient(0, 0, span * 0.05, 0, 0, span * 0.95);
      halo.addColorStop(0, 'rgba(255,110,70,.34)');
      halo.addColorStop(0.5, 'rgba(200,60,60,.14)');
      halo.addColorStop(1, 'rgba(160,40,60,0)');
      c.fillStyle = halo;
      c.beginPath();
      c.arc(0, 0, span * 0.95, 0, TAU);
      c.fill();
      c.restore();
      const rim = 'rgba(255,160,120,.86)';
      const rimW = Math.max(1.8, span * 0.016);
      // 翅膀（上下扇动）——先画，压在身体后面
      const wingGrad = c.createLinearGradient(0, -span * 0.55, 0, span * 0.05);
      wingGrad.addColorStop(0, 'rgba(96,42,52,.98)');
      wingGrad.addColorStop(0.55, 'rgba(40,20,34,.98)');
      wingGrad.addColorStop(1, 'rgba(16,9,22,.98)');
      for (const side of [-1, 1]) {
        const lift = flap * span * 0.32 * (side === 1 ? 1 : 0.86);
        c.save();
        c.translate(0, -span * 0.02);
        c.scale(1, side);
        c.beginPath();
        c.moveTo(-span * 0.06, 0);
        c.quadraticCurveTo(span * 0.1, -span * 0.36 - lift, span * 0.38, -span * 0.52 - lift);
        c.quadraticCurveTo(span * 0.14, -span * 0.16 - lift * 0.5, span * 0.14, span * 0.02);
        c.closePath();
        c.fillStyle = wingGrad;
        c.fill();
        c.strokeStyle = rim;
        c.lineWidth = rimW;
        c.stroke();
        // 翼尖羽
        c.beginPath();
        c.moveTo(span * 0.38, -span * 0.52 - lift);
        c.lineTo(span * 0.2, -span * 0.2 - lift * 0.6);
        c.lineTo(span * 0.31, -span * 0.36 - lift * 0.8);
        c.closePath();
        c.fillStyle = 'rgba(30,15,28,.96)';
        c.fill();
        c.stroke();
        c.restore();
      }
      // 尾羽
      c.beginPath();
      c.moveTo(-span * 0.16, -span * 0.02);
      c.lineTo(-span * 0.46, span * 0.08);
      c.lineTo(-span * 0.4, -span * 0.02);
      c.lineTo(-span * 0.18, -span * 0.09);
      c.closePath();
      c.fillStyle = 'rgba(26,13,26,.98)';
      c.fill();
      c.strokeStyle = rim;
      c.lineWidth = rimW;
      c.stroke();
      // 身体
      c.beginPath();
      c.ellipse(0, 0, span * 0.21, span * 0.105, 0, 0, TAU);
      c.fillStyle = 'rgba(24,12,24,.98)';
      c.fill();
      c.stroke();
      // 头
      c.beginPath();
      c.arc(span * 0.21, -span * 0.04, span * 0.08, 0, TAU);
      c.fillStyle = 'rgba(28,14,26,.98)';
      c.fill();
      c.stroke();
      // 喙
      c.beginPath();
      c.moveTo(span * 0.26, -span * 0.06);
      c.lineTo(span * 0.42, -span * 0.01);
      c.lineTo(span * 0.25, span * 0.02);
      c.closePath();
      c.fillStyle = 'rgba(255,190,120,.95)';
      c.fill();
      // 红眼
      c.save();
      c.fillStyle = '#ff6a4a';
      c.shadowColor = 'rgba(255,80,50,.95)';
      c.shadowBlur = 10;
      c.beginPath();
      c.arc(span * 0.245, -span * 0.05, Math.max(1.8, span * 0.026), 0, TAU);
      c.fill();
      c.restore();
      // 一声「嘎!」飘出来
      c.save();
      c.translate(span * 0.44, -span * 0.5 - elapsed * 0.018);
      c.rotate(-0.08);
      const ts = Math.max(20, span * 0.3);
      c.font = `900 ${ts}px ${FONT}`;
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      c.lineJoin = 'round';
      c.lineWidth = Math.max(4, ts * 0.16);
      c.strokeStyle = 'rgba(22,8,12,.9)';
      c.strokeText('嘎!', 0, 0);
      c.save();
      c.shadowColor = 'rgba(255,90,60,.9)';
      c.shadowBlur = ts * 0.4;
      c.fillStyle = '#ffd2b8';
      c.fillText('嘎!', 0, 0);
      c.restore();
      c.restore();
      c.restore();
    }

    function drawFeintWhistle(c, elapsed, dur, p, f) {
      const w = L.w;
      const h = L.h;
      const cx = w * (L.portrait ? 0.7 : 0.8);
      const cy = L.horizon - h * 0.33;
      const appear = clamp(elapsed / 120);
      const fade = 1 - clamp((elapsed - (dur - 110)) / 110);
      const alpha = appear * fade;
      c.save();
      c.globalAlpha = clamp(alpha);
      c.globalCompositeOperation = 'lighter';
      // 声波弧
      for (let i = 0; i < 3; i += 1) {
        const ph = ((elapsed / 320 + i * 0.33) % 1);
        const r = lerp(16, clamp(w * 0.16, 60, 150), ph);
        c.strokeStyle = `rgba(255,150,110,${(1 - ph) * 0.75})`;
        c.lineWidth = 2.6;
        c.beginPath();
        c.arc(cx, cy, r, Math.PI * 0.62, Math.PI * 1.38);
        c.stroke();
      }
      c.restore();
      // 红字「嘘——!」：靠右但不出屏
      c.save();
      c.globalAlpha = clamp(alpha);
      const size = clamp(w * 0.055, 24, 52);
      c.font = `900 ${size}px ${FONT}`;
      c.textAlign = 'left';
      c.textBaseline = 'middle';
      const tw = c.measureText('嘘——!').width || size * 3;
      const tx = Math.min(cx + size * 0.15, w - tw - 14);
      const ty = cy - size * 0.2;
      c.lineJoin = 'round';
      c.lineWidth = Math.max(4, size * 0.16);
      c.strokeStyle = 'rgba(24,8,12,.9)';
      c.strokeText('嘘——!', tx, ty);
      c.save();
      c.shadowColor = 'rgba(255,90,60,.9)';
      c.shadowBlur = size * 0.45;
      c.fillStyle = '#ff8a70';
      c.fillText('嘘——!', tx, ty);
      c.restore();
      c.fillStyle = '#ffe2d6';
      c.fillText('嘘——!', tx, ty);
      c.restore();
    }

    function drawTumbleweedShape(c, x, y, r, rot, alpha = 1) {
      c.save();
      c.globalAlpha *= alpha;
      c.translate(x, y);
      c.rotate(rot);
      // 球影
      c.fillStyle = 'rgba(4,2,8,.45)';
      c.beginPath();
      c.ellipse(0, r * 0.95, r * 0.9, r * 0.2, 0, 0, TAU);
      c.fill();
      // 球体
      c.fillStyle = 'rgba(74,46,34,.5)';
      c.beginPath();
      c.arc(0, 0, r, 0, TAU);
      c.fill();
      c.strokeStyle = 'rgba(210,158,104,.86)';
      c.lineWidth = Math.max(1.3, r * 0.06);
      c.lineCap = 'round';
      // 交错藤条
      for (let i = 0; i < 9; i += 1) {
        const a = (i / 9) * TAU;
        c.beginPath();
        c.ellipse(0, 0, r * (0.62 + 0.3 * hash(i + 3)), r * 0.96, a, 0, TAU);
        c.stroke();
      }
      c.beginPath();
      c.arc(0, 0, r * 0.98, 0, TAU);
      c.stroke();
      // 断枝
      c.strokeStyle = 'rgba(190,134,86,.8)';
      c.lineWidth = Math.max(1.2, r * 0.05);
      for (let i = 0; i < 5; i += 1) {
        const a = hash(i * 5.1) * TAU;
        c.beginPath();
        c.moveTo(Math.cos(a) * r * 0.2, Math.sin(a) * r * 0.2);
        c.quadraticCurveTo(Math.cos(a + 0.4) * r * 0.7, Math.sin(a + 0.4) * r * 0.7, Math.cos(a) * r * 1.12, Math.sin(a) * r * 1.12);
        c.stroke();
      }
      c.restore();
    }

    function drawFeintTumbleweed(c, elapsed, dur, p, f) {
      const w = L.w;
      const h = L.h;
      const dir = hash((f.id || 'tw').length * 2.3 + 0.7) < 0.5 ? 1 : -1;
      const x = dir > 0 ? lerp(-0.1 * w, 1.1 * w, p) : lerp(1.1 * w, -0.1 * w, p);
      const y = L.horizon + h * 0.145;
      const r = clamp(w * 0.036, 24, 48);
      const rot = (p * 13 * dir) + (f.ambient ? 0 : 0.4);
      const fade = clamp(elapsed / 90) * (1 - clamp((elapsed - (dur - 110)) / 110));
      // 拖尾尘
      c.save();
      for (let i = 1; i <= 4; i += 1) {
        const tx = x - dir * i * r * 0.55;
        const a = (1 - i / 5) * 0.24 * fade;
        const gr = c.createRadialGradient(tx, y + r * 0.5, 0, tx, y + r * 0.5, r * (0.7 + i * 0.25));
        gr.addColorStop(0, `rgba(196,150,116,${a})`);
        gr.addColorStop(1, 'rgba(196,150,116,0)');
        c.fillStyle = gr;
        c.beginPath();
        c.ellipse(tx, y + r * 0.55, r * (0.7 + i * 0.25), r * 0.34, 0, 0, TAU);
        c.fill();
      }
      c.restore();
      drawTumbleweedShape(c, x, y, r, rot, fade);
    }

    /* ----------------------------- 角色绘制 ----------------------------- */
    const POSE_DEF = {
      idle: { arm: [[24, -205], [42, -176], [47, -142]], gunAng: 1.2, gunOn: false, lean: 0, shift: 0, hat: true },
      tense: { arm: [[24, -205], [45, -177], [49, -137]], gunAng: 1.35, gunOn: false, lean: 0, shift: 0, hat: true },
      shoot: { arm: [[26, -206], [68, -196], [102, -182]], gunAng: 0, gunOn: true, lean: 0.015, shift: 0, hat: true },
      win: { arm: [[26, -206], [54, -238], [68, -274]], gunAng: -1.42, gunOn: true, lean: 0.008, shift: 0, hat: true },
      taunt: { arm: [[26, -206], [50, -236], [58, -262]], gunAng: 0, gunOn: false, lean: 0.012, shift: 0, hat: true },
      misfire: { arm: [[26, -206], [56, -173], [80, -140]], gunAng: 0.86, gunOn: true, lean: 0.05, shift: 3, hat: true },
      hit: { arm: [[20, -202], [6, -186], [-8, -164]], gunAng: 0, gunOn: false, lean: -0.1, shift: -2, hat: false },
      lose: { arm: [[24, -203], [38, -170], [42, -138]], gunAng: 1.2, gunOn: false, lean: -0.028, shift: 4, hat: true },
    };
    const HAT_OFFSET = { x: 8, y: -292 };

    function pathPoncho(c) {
      c.beginPath();
      c.moveTo(-34, -226);
      c.quadraticCurveTo(-62, -178, -60, -112);
      c.lineTo(-46, -98);
      c.lineTo(-35, -113);
      c.lineTo(-23, -94);
      c.lineTo(-9, -110);
      c.lineTo(4, -92);
      c.lineTo(18, -109);
      c.lineTo(32, -94);
      c.lineTo(46, -110);
      c.lineTo(62, -99);
      c.lineTo(68, -118);
      c.quadraticCurveTo(74, -176, 36, -226);
      c.quadraticCurveTo(2, -238, -34, -226);
      c.closePath();
    }
    function pathHead(c) {
      c.beginPath();
      c.moveTo(-14, -274);
      c.quadraticCurveTo(2, -285, 16, -278);
      c.quadraticCurveTo(24, -271, 26, -263);
      c.lineTo(32, -256);
      c.lineTo(25, -250);
      c.quadraticCurveTo(24, -241, 12, -238);
      c.lineTo(-6, -236);
      c.quadraticCurveTo(-18, -246, -16, -262);
      c.closePath();
    }
    function pathHatBrim(c) {
      c.beginPath();
      c.moveTo(-58, -272);
      c.quadraticCurveTo(-30, -283, 0, -280);
      c.quadraticCurveTo(34, -278, 62, -286);
      c.quadraticCurveTo(71, -278, 60, -270);
      c.quadraticCurveTo(30, -270, 0, -270);
      c.quadraticCurveTo(-34, -270, -58, -272);
      c.closePath();
    }
    function pathHatCrown(c) {
      c.beginPath();
      c.moveTo(-28, -279);
      c.quadraticCurveTo(-30, -302, -14, -313);
      c.quadraticCurveTo(-4, -306, 4, -310);
      c.quadraticCurveTo(14, -317, 26, -306);
      c.quadraticCurveTo(30, -292, 28, -279);
      c.closePath();
    }
    function pathTorso(c) {
      c.beginPath();
      c.moveTo(-22, -128);
      c.lineTo(-30, -210);
      c.quadraticCurveTo(-2, -230, 30, -212);
      c.lineTo(24, -128);
      c.closePath();
    }
    function pathGun(c, grow) {
      rr(c, 7, -4.6, 38 + grow, 8 + grow, 2.6);
      c.fill();
      if (grow > 0) c.stroke();
      c.beginPath();
      c.arc(9, -0.5, 8 + grow * 0.5, 0, TAU);
      c.fill();
      if (grow > 0) c.stroke();
      c.beginPath();
      c.moveTo(3, 2);
      c.lineTo(-8, 2);
      c.lineTo(-12, 17);
      c.lineTo(-1, 18);
      c.closePath();
      c.fill();
      if (grow > 0) c.stroke();
    }

    // 单色剪影层（用于外发光 / 霓虹描边 / 墨色主体）
    function drawFigurePass(c, def, fill, stroke, grow, alpha, hat) {
      c.save();
      c.globalAlpha *= alpha;
      c.fillStyle = fill;
      c.strokeStyle = stroke;
      c.lineCap = 'round';
      c.lineJoin = 'round';
      // 腿
      c.lineWidth = 21 + grow;
      c.beginPath();
      c.moveTo(-12, -124);
      c.quadraticCurveTo(-17, -66, -23, -12);
      c.stroke();
      c.lineWidth = 23 + grow;
      c.beginPath();
      c.moveTo(11, -124);
      c.quadraticCurveTo(17, -64, 24, -12);
      c.stroke();
      // 靴子
      c.beginPath();
      c.moveTo(-37 - grow * 0.4, -14);
      c.lineTo(-10, -14);
      c.lineTo(-8, -2);
      c.lineTo(-1, 2);
      c.lineTo(-37, 5);
      c.closePath();
      c.fill();
      if (grow > 0) c.stroke();
      c.beginPath();
      c.moveTo(10, -14);
      c.lineTo(39, -13);
      c.lineTo(47, -2);
      c.lineTo(53, 3);
      c.lineTo(9, 5);
      c.closePath();
      c.fill();
      if (grow > 0) c.stroke();
      // 躯干
      pathTorso(c);
      c.fill();
      if (grow > 0) c.stroke();
      // 披风
      pathPoncho(c);
      c.fill();
      if (grow > 0) {
        c.lineWidth = grow;
        c.stroke();
      }
      // 脖子
      c.lineWidth = 13 + grow;
      c.beginPath();
      c.moveTo(2, -243);
      c.lineTo(4, -232);
      c.stroke();
      // 头
      pathHead(c);
      c.fill();
      if (grow > 0) {
        c.lineWidth = grow;
        c.stroke();
      }
      // 帽子
      if (hat) {
        pathHatBrim(c);
        c.fill();
        if (grow > 0) {
          c.lineWidth = grow;
          c.stroke();
        }
        pathHatCrown(c);
        c.fill();
        if (grow > 0) {
          c.lineWidth = grow;
          c.stroke();
        }
      }
      // 手臂
      const [sh, elbow, hand] = def.arm;
      c.lineWidth = 15 + grow;
      c.beginPath();
      c.moveTo(sh[0], sh[1]);
      c.quadraticCurveTo(elbow[0], elbow[1], hand[0], hand[1]);
      c.stroke();
      c.beginPath();
      c.arc(hand[0], hand[1], 8.5 + grow * 0.5, 0, TAU);
      c.fill();
      if (grow > 0) c.stroke();
      // 枪
      if (def.gunOn) {
        c.save();
        c.translate(hand[0], hand[1]);
        c.rotate(def.gunAng);
        pathGun(c, grow * 0.6);
        c.restore();
      }
      c.restore();
    }

    function drawFigureDetails(c, def, slot, pose) {
      const color = P_COLORS[slot];
      const rgb = P_RGB[slot];
      c.save();
      c.lineCap = 'round';
      c.lineJoin = 'round';
      // 披风上的 serape 条纹（玩家色）
      c.save();
      pathPoncho(c);
      c.clip();
      const stripeA = 0.74;
      for (let k = 0; k < 3; k += 1) {
        const y0 = -152 + k * 13;
        c.strokeStyle = rgba(rgb, stripeA * (k === 1 ? 0.95 : 0.72));
        c.lineWidth = 5.2;
        c.beginPath();
        for (let i = 0; i <= 10; i += 1) {
          const x = -70 + i * 14;
          const y = y0 + Math.sin(i * 1.4 + k * 0.8) * 5 + (i % 2 === 0 ? 3 : -3);
          if (i === 0) c.moveTo(x, y);
          else c.lineTo(x, y);
        }
        c.stroke();
      }
      // 锯齿下摆的亮边
      c.strokeStyle = rgba(rgb, 0.9);
      c.lineWidth = 3;
      c.beginPath();
      c.moveTo(-58, -108);
      c.lineTo(-46, -98);
      c.lineTo(-35, -113);
      c.lineTo(-23, -94);
      c.lineTo(-9, -110);
      c.lineTo(4, -92);
      c.lineTo(18, -109);
      c.lineTo(32, -94);
      c.lineTo(46, -110);
      c.lineTo(62, -99);
      c.lineTo(68, -116);
      c.stroke();
      // 披风竖向高光
      const lg = c.createLinearGradient(-60, 0, 70, 0);
      lg.addColorStop(0, rgba(rgb, 0.34));
      lg.addColorStop(0.45, 'rgba(255,255,255,0)');
      lg.addColorStop(1, rgba(rgb, 0.22));
      c.fillStyle = lg;
      c.fillRect(-70, -240, 150, 160);
      c.restore();
      // 帽带
      if (def.hat) {
        c.strokeStyle = rgba(rgb, 0.95);
        c.lineWidth = 6;
        c.beginPath();
        c.moveTo(-26, -283);
        c.quadraticCurveTo(0, -286, 26, -283);
        c.stroke();
        // 帽檐高光
        c.strokeStyle = 'rgba(255,244,230,.5)';
        c.lineWidth = 2;
        c.beginPath();
        c.moveTo(-54, -273);
        c.quadraticCurveTo(-28, -281, 0, -279);
        c.quadraticCurveTo(34, -277, 60, -284);
        c.stroke();
      }
      // 腰带 + 枪套
      c.fillStyle = '#24131c';
      rr(c, -25, -137, 50, 13, 4);
      c.fill();
      c.fillStyle = '#ffcf7a';
      rr(c, -7, -138, 14, 15, 3);
      c.fill();
      c.fillStyle = '#3a2016';
      rr(c, -4, -135, 8, 9, 2);
      c.fill();
      if (!def.gunOn) {
        c.save();
        c.translate(45, -127);
        c.rotate(0.28);
        c.fillStyle = '#170d1c';
        rr(c, -8, -6, 17, 34, 6);
        c.fill();
        c.strokeStyle = rgba(rgb, 0.65);
        c.lineWidth = 2;
        rr(c, -8, -6, 17, 34, 6);
        c.stroke();
        // 露出的枪柄
        c.fillStyle = '#2c1a1e';
        rr(c, -2, -19, 9, 15, 3);
        c.fill();
        c.restore();
      }
      // 警徽星
      c.save();
      c.fillStyle = 'rgba(255,207,122,.95)';
      c.shadowColor = 'rgba(255,180,80,.9)';
      c.shadowBlur = 8;
      starPath(c, 8, -197, 5, 8.5, 3.6, 0.1);
      c.fill();
      c.restore();
      // 眼睛
      if (pose === 'hit') {
        c.strokeStyle = rgba(rgb, 0.95);
        c.lineWidth = 3;
        c.beginPath();
        c.moveTo(13, -265);
        c.lineTo(21, -257);
        c.moveTo(21, -265);
        c.lineTo(13, -257);
        c.stroke();
      } else if (pose === 'lose') {
        c.strokeStyle = rgba(rgb, 0.9);
        c.lineWidth = 3;
        c.beginPath();
        c.moveTo(13, -260);
        c.quadraticCurveTo(17, -257, 22, -260);
        c.stroke();
      } else {
        c.save();
        c.fillStyle = rgba(rgb, 1);
        c.shadowColor = rgba(rgb, 0.95);
        c.shadowBlur = 9;
        c.beginPath();
        c.ellipse(17, -261, 3.2, 2.6, 0, 0, TAU);
        c.fill();
        c.restore();
      }
      // 披风迎光边
      c.strokeStyle = 'rgba(255,244,230,.28)';
      c.lineWidth = 2;
      c.beginPath();
      c.moveTo(-33, -224);
      c.quadraticCurveTo(-58, -178, -58, -118);
      c.stroke();
      c.restore();
    }

    function drawCharacterAura(c, slot, pose, now) {
      const ch = L.chars[slot];
      const rgb = P_RGB[slot];
      const isMine = slot === mySlot;
      const cx = ch.x;
      const cy = ch.feetY - ch.charH * 0.56;
      let a = isMine ? 0.28 : 0.15;
      if (S.phase === 'armed') a += 0.08 * S.heartPulse + (isMine ? 0.06 : 0);
      if (S.phase === 'go') a += 0.12;
      if (S.phase === 'over') {
        const w = S.over && (S.over.winner === 0 || S.over.winner === 1) ? S.over.winner : null;
        if (w === slot) a = 0.5 + 0.1 * Math.sin(now * 0.005);
        else if (w != null) a = 0.05;
      } else if (S.phase === 'result' && S.cine) {
        if (S.cine.kind === 'shot' && S.cine.winner === slot) a += 0.1;
        if (S.cine.kind === 'shot' && S.cine.loser === slot) a *= 0.65;
      }
      const r = ch.charH * (isMine ? 0.95 : 0.85);
      const g = c.createRadialGradient(cx, cy, ch.charH * 0.08, cx, cy, r);
      g.addColorStop(0, rgba(rgb, a));
      g.addColorStop(0.55, rgba(rgb, a * 0.38));
      g.addColorStop(1, rgba(rgb, 0));
      c.save();
      c.globalCompositeOperation = 'lighter';
      c.fillStyle = g;
      c.beginPath();
      c.ellipse(cx, cy, r, r * 1.12, 0, 0, TAU);
      c.fill();
      c.restore();
      // 脚下光斑 + 玩家色环
      c.save();
      c.fillStyle = 'rgba(3,2,8,.55)';
      c.beginPath();
      c.ellipse(cx + ch.dir * ch.charH * 0.05, ch.feetY + ch.charH * 0.02, ch.charH * 0.32, ch.charH * 0.06, 0, 0, TAU);
      c.fill();
      if (isMine) {
        const pulse = 0.45 + 0.25 * Math.sin(now * 0.004 + slot) + (S.phase === 'armed' ? 0.25 * S.heartPulse : 0);
        c.strokeStyle = rgba(rgb, clamp(pulse + (S.phase === 'go' ? 0.25 : 0), 0, 1));
        c.lineWidth = Math.max(2, ch.charH * 0.012);
        c.shadowColor = rgba(rgb, 0.9);
        c.shadowBlur = 14;
        c.beginPath();
        c.ellipse(cx + ch.dir * ch.charH * 0.03, ch.feetY + ch.charH * 0.03, ch.charH * 0.4, ch.charH * 0.075, 0, 0, TAU);
        c.stroke();
      }
      c.restore();
    }

    function drawCharacters(c, now) {
      for (let slot = 0; slot < 2; slot += 1) {
        const ch = L.chars[slot];
        const s = ch.s;
        const pose = S.pose[slot] || 'idle';
        const def = POSE_DEF[pose] || POSE_DEF.idle;
        const color = P_COLORS[slot];
        const isMine = slot === mySlot;
        drawCharacterAura(c, slot, pose, now);

        // 呼吸 & 姿态
        let breathRate = 1.9;
        let breathAmp = 1.9;
        if (S.phase === 'ready') {
          breathRate = 2.2;
          breathAmp = 2.2;
        } else if (S.phase === 'armed') {
          breathRate = 4.6;
          breathAmp = 1.9 + 1.3 * S.heartPulse;
        } else if (S.phase === 'go') {
          breathRate = 7;
          breathAmp = 1.6 + 1.6 * S.heartPulse;
        } else if (S.phase === 'result' || S.phase === 'over') {
          breathRate = 2.2;
          breathAmp = 2.4;
        }
        const bob = Math.sin((now * 0.001 * breathRate) + slot * 1.7) * breathAmp;
        const extraBob = pose === 'lose' ? 2 : 0;

        c.save();
        c.translate(ch.x, ch.feetY + (bob + extraBob) * s);
        c.rotate(def.lean);
        c.scale(ch.dir * s, s);

        const hatOn = def.hat && !S.hatOff[slot];
        // 外发光（玩家色）
        const glowA = isMine ? 0.2 : 0.12;
        if (S.phase === 'over') {
          const w = S.over && (S.over.winner === 0 || S.over.winner === 1) ? S.over.winner : null;
          drawFigurePass(c, def, color, color, 15, w === slot ? 0.28 : 0.08, hatOn);
          drawFigurePass(c, def, color, color, 8, w === slot ? 0.42 : 0.16, hatOn);
        } else {
          drawFigurePass(c, def, color, color, 15, glowA, hatOn);
          drawFigurePass(c, def, color, color, 7.5, isMine || S.phase === 'armed' || S.phase === 'go' ? 0.46 : 0.32, hatOn);
        }
        // 霓虹描边
        drawFigurePass(c, def, color, color, 3.8, 0.96, hatOn);
        // 墨色主体（遮住内部，只留霓虹边）
        drawFigurePass(c, def, '#0d0819', '#0d0819', 0, 1, hatOn);
        // 细节
        drawFigureDetails(c, def, slot, pose);
        c.restore();
      }
    }

    function drawCharacterLabels(c, now) {
      const inResult = S.phase === 'result' && S.result;
      for (let slot = 0; slot < 2; slot += 1) {
        const ch = L.chars[slot];
        const rgb = P_RGB[slot];
        const isMine = slot === mySlot;
        const fs = clamp(ch.charH * 0.062, 11, 15);
        // 脚下名字牌
        const label = `${slot === 0 ? 'P1' : 'P2'} · ${shortName(slot)}${isMine ? '（你）' : ''}`;
        c.save();
        c.font = `800 ${fs}px ${FONT}`;
        c.textAlign = 'center';
        c.textBaseline = 'middle';
        const tw = Math.min(c.measureText(label).width, L.w * 0.42);
        const pw = tw + fs * 1.3;
        const ph = fs * 1.9;
        const ly = L.labelY;
        c.fillStyle = 'rgba(7,5,14,.62)';
        rr(c, ch.x - pw / 2, ly - ph / 2, pw, ph, ph / 2);
        c.fill();
        c.strokeStyle = rgba(rgb, isMine ? 0.75 : 0.4);
        c.lineWidth = 1.2;
        rr(c, ch.x - pw / 2, ly - ph / 2, pw, ph, ph / 2);
        c.stroke();
        c.fillStyle = rgba(rgb, isMine ? 1 : 0.86);
        c.fillText(label, ch.x, ly + 0.5, L.w * 0.42);
        c.restore();

        if (inResult) {
          // 结果期：头顶显示本回合反应/判定（YOU 标签让位）
          const done = now - S.resultAt;
          const pop = easeOutBack(clamp(done / 240));
          if (pop > 0.02) {
            const r = S.result;
            let text = '';
            let fillRgb = rgb;
            let bgRgb = [10, 7, 20];
            const rx = Array.isArray(r.reactionMs) ? r.reactionMs : [];
            const isDoubleR = !!(r.rule && r.rule.double);
            if (r.outcome === 'shot') {
              if (rx[slot] != null) text = fmtMs(rx[slot]);
              else text = isDoubleR ? '未完成' : '没开火';
              if (r.winner === slot) fillRgb = [255, 244, 230];
            } else if (r.outcome === 'false-start') {
              const fsArr = Array.isArray(r.falseStart) ? r.falseStart : [];
              const bf = Array.isArray(r.beforeGoMs) ? r.beforeGoMs : [];
              if (fsArr[slot]) {
                text = `抢跑 −${fmtMs(bf[slot])}`;
                fillRgb = [255, 130, 104];
                bgRgb = [60, 10, 12];
              } else {
                text = '收下回合';
                fillRgb = [255, 230, 180];
              }
            } else if (r.outcome === 'simul') {
              text = `${fmtMs(rx[slot])} · 重赛`;
              fillRgb = [255, 214, 150];
            } else {
              text = isDoubleR ? '未完成 · 重赛' : '没开火 · 重赛';
              fillRgb = [220, 205, 190];
            }
            const cfs = clamp(ch.charH * 0.075, 12, 18);
            c.save();
            c.translate(ch.x, ch.feetY - ch.charH - ch.charH * 0.16);
            c.scale(pop, pop);
            c.font = `900 ${cfs}px ${FONT}`;
            c.textAlign = 'center';
            c.textBaseline = 'middle';
            const ww = c.measureText(text).width + cfs * 1.5;
            const hh = cfs * 2.1;
            c.fillStyle = 'rgba(7,5,14,.84)';
            rr(c, -ww / 2, -hh / 2, ww, hh, hh / 2);
            c.fill();
            c.strokeStyle = rgba(fillRgb, 0.9);
            c.lineWidth = 2;
            rr(c, -ww / 2, -hh / 2, ww, hh, hh / 2);
            c.stroke();
            c.fillStyle = rgba(fillRgb, 1);
            c.shadowColor = rgba(fillRgb, 0.7);
            c.shadowBlur = 10;
            c.fillText(text, 0, 0.5);
            c.restore();
          }
        } else if (S.phase !== 'over' && isMine) {
          // YOU 标签（本地玩家）
          const tagY = ch.feetY - ch.charH - ch.charH * 0.16 + Math.sin(now * 0.004) * 3;
          const tfs = clamp(ch.charH * 0.07, 11, 15);
          c.save();
          c.translate(ch.x, tagY);
          c.font = `800 ${tfs}px ${FONT}`;
          c.textAlign = 'center';
          c.textBaseline = 'middle';
          const label2 = 'YOU · 你';
          const ww = c.measureText(label2).width + tfs * 1.5;
          const hh = tfs * 2.05;
          c.fillStyle = rgba(rgb, 0.96);
          c.shadowColor = rgba(rgb, 0.9);
          c.shadowBlur = 16;
          rr(c, -ww / 2, -hh / 2, ww, hh, hh / 2);
          c.fill();
          c.shadowBlur = 0;
          c.fillStyle = '#0a0614';
          c.fillText(label2, 0, 0.5);
          // 小三角
          c.beginPath();
          c.moveTo(-tfs * 0.45, hh / 2 - 1);
          c.lineTo(0, hh / 2 + tfs * 0.55);
          c.lineTo(tfs * 0.45, hh / 2 - 1);
          c.closePath();
          c.fill();
          c.restore();
        }
      }
    }

    /* ----------------------------- 枪火 / 命中 ----------------------------- */
    function misfireMuzzle(slot) {
      const ch = L.chars[slot];
      const s = ch.s;
      return { x: ch.x + ch.dir * 112 * s, y: ch.feetY - 106 * s };
    }

    function drawMuzzleFlash(c, slot, p, misfire = false) {
      const g = charGeom(slot);
      const m = misfire ? misfireMuzzle(slot) : g.muzzle;
      const dir = g.dir;
      const age = clamp(p);
      const alpha = 1 - age;
      const size = L.charH * (misfire ? 0.14 : 0.19) * (0.8 + 0.4 * Math.sin(age * Math.PI));
      c.save();
      c.translate(m.x, m.y);
      c.scale(dir, 1);
      c.globalCompositeOperation = 'lighter';
      // 核心光
      const core = c.createRadialGradient(0, 0, 0, 0, 0, size * 2.1);
      core.addColorStop(0, `rgba(255,250,224,${0.95 * alpha})`);
      core.addColorStop(0.28, `rgba(255,214,130,${0.8 * alpha})`);
      core.addColorStop(0.6, rgba(P_RGB[slot], 0.4 * alpha));
      core.addColorStop(1, rgba(P_RGB[slot], 0));
      c.fillStyle = core;
      c.beginPath();
      c.arc(0, 0, size * 2.1, 0, TAU);
      c.fill();
      // 星形枪口焰
      c.fillStyle = `rgba(255,232,168,${0.95 * alpha})`;
      c.beginPath();
      const spikes = 7;
      for (let i = 0; i < spikes * 2; i += 1) {
        const a = (i / (spikes * 2)) * TAU + 0.18;
        const r = i % 2 === 0 ? size * (1.25 + 0.55 * hash(i + 2)) : size * 0.42;
        const px = Math.cos(a) * r + (i % 2 === 0 ? size * 0.3 : 0);
        const py = Math.sin(a) * r;
        if (i === 0) c.moveTo(px, py);
        else c.lineTo(px, py);
      }
      c.closePath();
      c.fill();
      c.restore();
      // 白烟
      c.save();
      c.globalAlpha = alpha * 0.5;
      c.fillStyle = 'rgba(255,244,230,.5)';
      c.beginPath();
      c.arc(m.x + dir * size * 0.4, m.y - size * 0.4 * age, size * (0.5 + age * 0.8), 0, TAU);
      c.fill();
      c.restore();
    }

    function drawTracer(c, a, b, p, rgb, alpha = 1) {
      if (p <= 0) return;
      const pp = clamp(p);
      const hx = lerp(a.x, b.x, pp);
      const hy = lerp(a.y, b.y, pp);
      const tp = Math.max(0, pp - 0.36);
      const tx = lerp(a.x, b.x, tp);
      const ty = lerp(a.y, b.y, tp);
      c.save();
      c.globalCompositeOperation = 'lighter';
      c.lineCap = 'round';
      const grad = c.createLinearGradient(tx, ty, hx, hy);
      grad.addColorStop(0, rgba(rgb, 0));
      grad.addColorStop(0.55, rgba(rgb, 0.55 * alpha));
      grad.addColorStop(1, `rgba(255,246,224,${0.95 * alpha})`);
      c.strokeStyle = grad;
      c.lineWidth = Math.max(4, L.charH * 0.03);
      c.beginPath();
      c.moveTo(tx, ty);
      c.lineTo(hx, hy);
      c.stroke();
      c.strokeStyle = `rgba(255,250,236,${0.92 * alpha})`;
      c.lineWidth = Math.max(1.6, L.charH * 0.009);
      c.beginPath();
      c.moveTo(lerp(tx, hx, 0.35), lerp(ty, hy, 0.35));
      c.lineTo(hx, hy);
      c.stroke();
      const hr = Math.max(10, L.charH * 0.065);
      const hg = c.createRadialGradient(hx, hy, 0, hx, hy, hr);
      hg.addColorStop(0, `rgba(255,252,238,${0.98 * alpha})`);
      hg.addColorStop(0.35, rgba(rgb, 0.85 * alpha));
      hg.addColorStop(1, rgba(rgb, 0));
      c.fillStyle = hg;
      c.beginPath();
      c.arc(hx, hy, hr, 0, TAU);
      c.fill();
      c.restore();
    }

    function drawLooseTracer(c, slot, tMs) {
      if (tMs < 0 || tMs > 190) return;
      const p = clamp(tMs / 150);
      const g = charGeom(slot);
      const target = {
        x: g.muzzle.x + g.dir * L.w * 0.42,
        y: g.muzzle.y - L.charH * (0.22 + 0.1 * p),
      };
      drawTracer(c, g.muzzle, target, p, P_RGB[slot], 0.8);
    }

    function drawImpactBurst(c, point, tMs, slot) {
      if (tMs < 0) return;
      const { x, y } = point;
      const size = L.charH;
      const rgb = P_RGB[slot];
      c.save();
      c.globalCompositeOperation = 'lighter';
      // 放射星芒
      const open = easeOutCubic(clamp(tMs / 200));
      const fade = 1 - clamp((tMs - 200) / 520);
      if (fade > 0) {
        c.save();
        c.translate(x, y);
        c.rotate(-0.18);
        c.globalAlpha = clamp(fade);
        const R = size * (0.22 + 0.4 * open);
        for (let i = 0; i < 12; i += 1) {
          const a = (i / 12) * TAU;
          const len = i % 2 === 0 ? R * (0.7 + 0.5 * hash(i + 5)) : R * 0.36;
          const w = i % 2 === 0 ? 0.09 : 0.06;
          c.fillStyle = i % 2 === 0 ? 'rgba(255,236,190,.85)' : 'rgba(255,180,90,.7)';
          c.beginPath();
          c.moveTo(Math.cos(a - w) * R * 0.12, Math.sin(a - w) * R * 0.12);
          c.lineTo(Math.cos(a) * len, Math.sin(a) * len);
          c.lineTo(Math.cos(a + w) * R * 0.12, Math.sin(a + w) * R * 0.12);
          c.closePath();
          c.fill();
        }
        // 白色核心
        const cg = c.createRadialGradient(0, 0, 0, 0, 0, R * 0.5);
        cg.addColorStop(0, 'rgba(255,255,246,.95)');
        cg.addColorStop(0.4, 'rgba(255,220,150,.65)');
        cg.addColorStop(1, 'rgba(255,160,80,0)');
        c.fillStyle = cg;
        c.beginPath();
        c.arc(0, 0, R * 0.5, 0, TAU);
        c.fill();
        c.restore();
      }
      // 扩散环
      const ringP = clamp(tMs / 420);
      if (ringP < 1) {
        c.strokeStyle = rgba(rgb, 0.8 * (1 - ringP));
        c.lineWidth = Math.max(2, size * 0.018 * (1 - ringP * 0.5));
        c.beginPath();
        c.arc(x, y, size * (0.12 + 0.42 * easeOutCubic(ringP)), 0, TAU);
        c.stroke();
      }
      c.restore();
      // 弹孔（持续到回合结束）
      const holeA = clamp(tMs / 160);
      c.save();
      c.globalAlpha = holeA;
      c.translate(x, y);
      c.rotate(0.2);
      c.fillStyle = 'rgba(8,4,12,.92)';
      starPath(c, 0, 0, 6, Math.max(7, size * 0.055), Math.max(2.5, size * 0.02), 0.2);
      c.fill();
      c.strokeStyle = 'rgba(255,214,150,.8)';
      c.lineWidth = Math.max(1.6, size * 0.009);
      starPath(c, 0, 0, 6, Math.max(9, size * 0.07), Math.max(3.5, size * 0.024), 0.2);
      c.stroke();
      // 裂纹
      c.strokeStyle = 'rgba(255,214,150,.45)';
      c.lineWidth = 1.2;
      for (let i = 0; i < 5; i += 1) {
        const a = hash(i + 8) * TAU;
        c.beginPath();
        c.moveTo(Math.cos(a) * size * 0.07, Math.sin(a) * size * 0.07);
        c.lineTo(Math.cos(a + 0.2) * size * 0.15, Math.sin(a + 0.2) * size * 0.15);
        c.stroke();
      }
      c.restore();
    }

    function drawHitText(c, point, tMs, slot) {
      if (tMs < 0 || tMs > 1000 || !L) return;
      const ch = L.chars[slot];
      const size = clamp(L.charH * 0.32, 30, 104);
      const p = clamp(tMs / 150);
      const scale = lerp(1.8, 1, easeOutCubic(p));
      const alpha = clamp(tMs / 80) * (1 - clamp((tMs - 700) / 260));
      const rot = -0.11;
      // 往画面中央方向偏一点，避免贴边裁切 / 撞到上方结算大字
      const x = point.x + (ch.x < L.w * 0.5 ? 1 : -1) * L.charH * 0.6;
      const y = point.y + L.charH * 0.02 + Math.sin(tMs * 0.012) * 2;
      heroText(c, 'HIT!', x, y, {
        size,
        stops: [
          [0, '#fffbe9'],
          [0.42, '#ffd27a'],
          [1, '#ff7a3c'],
        ],
        glow: 'rgba(255,140,70,.95)',
        glowBlur: 28,
        outline: Math.max(5, size * 0.09),
        alpha,
        scale,
        rot,
      });
    }

    function drawRedX(c, slot, tMs) {
      if (tMs < 0) return;
      const ch = L.chars[slot];
      const g = charGeom(slot);
      const x = ch.x;
      const y = ch.feetY - ch.charH * 0.64;
      const r = ch.charH * 0.2;
      const p = easeOutBack(clamp(tMs / 220));
      const alpha = clamp(tMs / 80) * (1 - clamp((tMs - 1300) / 500));
      c.save();
      c.translate(x, y);
      c.rotate(-0.12);
      c.scale(p, p);
      c.globalAlpha = clamp(alpha);
      c.lineCap = 'round';
      c.strokeStyle = 'rgba(10,4,8,.9)';
      c.lineWidth = r * 0.46;
      c.beginPath();
      c.moveTo(-r * 0.72, -r * 0.72);
      c.lineTo(r * 0.72, r * 0.72);
      c.moveTo(r * 0.72, -r * 0.72);
      c.lineTo(-r * 0.72, r * 0.72);
      c.stroke();
      c.strokeStyle = '#ff5a3c';
      c.shadowColor = 'rgba(255,70,50,.95)';
      c.shadowBlur = 22;
      c.lineWidth = r * 0.32;
      c.beginPath();
      c.moveTo(-r * 0.72, -r * 0.72);
      c.lineTo(r * 0.72, r * 0.72);
      c.moveTo(r * 0.72, -r * 0.72);
      c.lineTo(-r * 0.72, r * 0.72);
      c.stroke();
      c.strokeStyle = 'rgba(255,214,200,.9)';
      c.shadowBlur = 0;
      c.lineWidth = r * 0.09;
      c.beginPath();
      c.moveTo(-r * 0.7, -r * 0.7);
      c.lineTo(r * 0.7, r * 0.7);
      c.moveTo(r * 0.7, -r * 0.7);
      c.lineTo(-r * 0.7, r * 0.7);
      c.stroke();
      c.restore();
      void g;
    }

    function drawFlyingHat(c, now) {
      const hf = S.hatFly;
      if (!hf) return;
      const t = (now - hf.at) / 1000;
      if (t < 0 || t > 1.08) return;
      const ch = L.chars[hf.slot];
      const size = ch.charH;
      const x = hf.x0 - ch.dir * size * 0.55 * t;
      const y = hf.y0 - size * 2.0 * t + size * 3.05 * t * t;
      const rot = ch.dir * t * 8.5;
      c.save();
      c.translate(x, y);
      c.rotate(rot);
      c.scale(ch.dir * ch.s * 0.85, ch.s * 0.85);
      drawFigurePass(c, { hat: true, arm: [[0, 0], [0, 0], [0, 0]], gunOn: false }, P_COLORS[hf.slot], P_COLORS[hf.slot], 8, 0.42, true);
      drawFigurePass(c, { hat: true, arm: [[0, 0], [0, 0], [0, 0]], gunOn: false }, P_COLORS[hf.slot], P_COLORS[hf.slot], 4, 0.9, true);
      drawFigurePass(c, { hat: true, arm: [[0, 0], [0, 0], [0, 0]], gunOn: false }, '#120a20', '#120a20', 0, 1, true);
      // 帽带
      c.strokeStyle = rgba(P_RGB[hf.slot], 0.95);
      c.lineWidth = 6;
      c.beginPath();
      c.moveTo(-26, -283);
      c.quadraticCurveTo(0, -286, 26, -283);
      c.stroke();
      c.restore();
    }

    function drawShotFx(c, now) {
      // 枪口焰（本地开火 / 结果里补画的对方开火）
      for (let slot = 0; slot < 2; slot += 1) {
        const t0 = S.fireFx[slot];
        if (t0 != null) {
          const dt = now - t0;
          if (dt >= 0 && dt < 150) drawMuzzleFlash(c, slot, dt / 150, false);
        }
      }
      if (S.misfireFx) {
        const dt = now - S.misfireFx.at;
        if (dt >= 0 && dt < 190) drawMuzzleFlash(c, S.misfireFx.slot, dt / 190, true);
      }
      // go 阶段：本地乐观曳光（结果未到前的“手感”反馈）
      if (S.phase === 'go') {
        for (let slot = 0; slot < 2; slot += 1) {
          const t0 = S.attempt.fired[slot];
          if (t0 == null) continue;
          const dt = now - t0;
          if (dt < 0 || dt > 220) continue;
          const g = charGeom(slot);
          const enemy = charGeom(1 - slot);
          drawTracer(c, g.muzzle, enemy.chest, clamp(dt / 160), P_RGB[slot], 0.95);
        }
      }
      // 结果电影
      if (S.phase === 'result' && S.cine) {
        const cine = S.cine;
        const t = now - S.resultAt;
        if (cine.kind === 'shot') {
          const w = cine.winner;
          const l = cine.loser;
          const gW = charGeom(w);
          const gL = charGeom(l);
          // 败者也开过火：一条打偏的曳光
          if (S.result && Array.isArray(S.result.reactionMs) && S.result.reactionMs[l] != null) {
            drawLooseTracer(c, l, t - 42);
          }
          const flight = cine.tracerEnd - cine.tracerStart;
          const p = clamp((t - 20) / Math.max(1, flight));
          if (t >= 16 && p < 1) {
            drawTracer(c, gW.muzzle, gL.chest, Math.pow(p, 0.72), P_RGB[w], 1);
          }
          const impactT = t - (cine.impactAt - S.resultAt);
          if (impactT >= 0) {
            drawImpactBurst(c, gL.chest, impactT, l);
            drawHitText(c, gL.chest, impactT, l);
          }
        } else if (cine.kind === 'simul') {
          const cp = clashPoint();
          const p = clamp((t - 15) / 135);
          if (p > 0 && p < 1) {
            for (let slot = 0; slot < 2; slot += 1) {
              drawTracer(c, charGeom(slot).muzzle, cp, Math.pow(p, 0.75), P_RGB[slot], 1);
            }
          }
          // 交接处星火
          if (t >= 150) {
            const dt = t - 150;
            const fade = 1 - clamp(dt / 320);
            if (fade > 0) {
              c.save();
              c.globalCompositeOperation = 'lighter';
              c.globalAlpha = clamp(fade);
              const R = Math.max(18, L.charH * 0.15);
              c.fillStyle = 'rgba(255,240,200,.9)';
              starPath(c, cp.x, cp.y, 8, R * (0.7 + 0.5 * easeOutCubic(clamp(dt / 160))), R * 0.24, dt * 0.004);
              c.fill();
              c.restore();
            }
          }
        } else if (cine.kind === 'false') {
          drawRedX(c, cine.f, t - 90);
        }
        if (S.hatFly) drawFlyingHat(c, now);
        // 枪口余烟（已有粒子，不重复）
      }
    }

    function drawParts(c, now) {
      const parts = S.parts;
      if (!parts.length) return;
      c.save();
      for (let i = 0; i < parts.length; i += 1) {
        const p = parts[i];
        const t = clamp(p.age / p.life);
        const alpha = p.alpha * (1 - t);
        if (alpha <= 0.01) continue;
        if (p.kind === 'dust' || p.kind === 'smoke') {
          const r = p.size + p.grow * p.age;
          const g = c.createRadialGradient(p.x, p.y, 0, p.x, p.y, r);
          g.addColorStop(0, rgba(p.rgb, alpha * 0.9));
          g.addColorStop(0.6, rgba(p.rgb, alpha * 0.45));
          g.addColorStop(1, rgba(p.rgb, 0));
          c.fillStyle = g;
          c.beginPath();
          c.arc(p.x, p.y, r, 0, TAU);
          c.fill();
        } else if (p.kind === 'spark') {
          c.save();
          c.globalCompositeOperation = 'lighter';
          c.strokeStyle = rgba(p.rgb, alpha);
          c.lineWidth = p.size;
          c.lineCap = 'round';
          c.beginPath();
          c.moveTo(p.x, p.y);
          c.lineTo(p.x - p.vx * 0.018, p.y - p.vy * 0.018);
          c.stroke();
          c.restore();
        } else if (p.kind === 'ring') {
          c.save();
          c.globalCompositeOperation = 'lighter';
          const rr2 = p.size * (0.16 + 0.84 * easeOutCubic(t));
          c.strokeStyle = rgba(p.rgb, alpha);
          c.lineWidth = Math.max(1.5, p.size * 0.02 * (1 - t) + 1);
          c.beginPath();
          c.arc(p.x, p.y, rr2, 0, TAU);
          c.stroke();
          c.restore();
        } else if (p.kind === 'casing') {
          c.save();
          c.translate(p.x, p.y);
          c.rotate(p.rot);
          c.globalAlpha = alpha;
          const lg = c.createLinearGradient(0, -p.size, 0, p.size);
          lg.addColorStop(0, '#fff0c0');
          lg.addColorStop(0.5, '#ffc65e');
          lg.addColorStop(1, '#b9761f');
          c.fillStyle = lg;
          rr(c, -p.size * 1.6, -p.size * 0.52, p.size * 3.2, p.size * 1.04, p.size * 0.4);
          c.fill();
          c.restore();
        } else if (p.kind === 'text') {
          c.save();
          c.globalAlpha = clamp(alpha * 1.1);
          c.font = `900 ${p.size}px ${FONT}`;
          c.textAlign = 'center';
          c.textBaseline = 'middle';
          c.lineJoin = 'round';
          c.lineWidth = Math.max(3, p.size * 0.16);
          c.strokeStyle = 'rgba(8,4,12,.9)';
          c.strokeText(p.text, p.x, p.y);
          c.fillStyle = rgba(p.rgb, 1);
          c.fillText(p.text, p.x, p.y);
          c.restore();
        } else if (p.kind === 'confetti') {
          c.save();
          c.translate(p.x, p.y);
          c.rotate(p.rot);
          c.globalAlpha = alpha;
          c.fillStyle = rgba(p.rgb, 1);
          rr(c, -p.size, -p.size * 0.5, p.size * 2, p.size, p.size * 0.3);
          c.fill();
          c.restore();
        }
      }
      c.restore();
    }

    /* =====================================================================
     * 9. 大字 / 屏幕特效 / 结算高光
     * ===================================================================== */
    function heroText(c, text, x, y, o = {}) {
      if (!text) return;
      const {
        size = 64,
        fill = '#fff4e6',
        stops = null,
        stroke = '#0b0616',
        glow = null,
        glowBlur = 24,
        alpha = 1,
        scale = 1,
        rot = 0,
        weight = 900,
        shadow = true,
        outline = 0,
        align = 'center',
      } = o;
      if (alpha <= 0.01 || scale <= 0.02) return;
      c.save();
      c.translate(x, y);
      if (rot) c.rotate(rot);
      if (scale !== 1) c.scale(scale, scale);
      c.globalAlpha *= clamp(alpha);
      c.textAlign = align;
      c.textBaseline = 'middle';
      c.font = `${weight} ${size}px ${FONT}`;
      c.lineJoin = 'round';
      c.lineCap = 'round';
      if (shadow) {
        c.fillStyle = 'rgba(5, 3, 12, .82)';
        c.fillText(text, size * 0.05, size * 0.065);
      }
      if (outline > 0) {
        c.strokeStyle = stroke;
        c.lineWidth = outline;
        c.strokeText(text, 0, 0);
      }
      if (glow) {
        c.save();
        c.shadowColor = glow;
        c.shadowBlur = glowBlur;
        c.fillStyle = fill;
        c.fillText(text, 0, 0);
        c.restore();
      }
      if (stops && stops.length) {
        const g = c.createLinearGradient(0, -size * 0.62, 0, size * 0.62);
        for (const [pos, col] of stops) g.addColorStop(clamp(pos), col);
        c.fillStyle = g;
      } else {
        c.fillStyle = fill;
      }
      c.fillText(text, 0, 0);
      c.restore();
    }

    function fitSize(c, text, base, maxW, weight = 900) {
      c.save();
      c.font = `${weight} ${base}px ${FONT}`;
      const tw = c.measureText(text).width || 1;
      c.restore();
      if (tw > maxW && maxW > 0) return Math.max(9, base * (maxW / tw));
      return base;
    }

    const INTRO_TAGS = ['别眨眼 · 0.2 秒定胜负', '手快有，手慢……洗碗', '风停了，就该拔枪了'];

    function drawBadgeStars(c, cx, by, size, alpha, round) {
      const w = S.w;
      const off = Math.min(w * 0.36, size * 2.5);
      if (w < 520) return;
      for (const dir of [-1, 1]) {
        const x = cx + dir * off;
        if (x < w * 0.04 || x > w * 0.96) continue;
        c.save();
        c.globalAlpha = clamp(alpha);
        c.translate(x, by + Math.sin((S.frameNo || 0) * 0.02 + dir) * 4);
        c.rotate((dir * (round || 1) * 0.22) + (S.frameNo || 0) * 0.0012 * dir);
        const r = clamp(size * 0.2, 14, 34);
        c.fillStyle = 'rgba(255, 190, 110, .92)';
        c.shadowColor = 'rgba(255, 140, 60, .9)';
        c.shadowBlur = 18;
        starPath(c, 0, 0, 5, r, r * 0.44, 0);
        c.fill();
        c.shadowBlur = 0;
        c.fillStyle = 'rgba(30, 14, 8, .72)';
        c.beginPath();
        c.arc(0, 0, r * 0.28, 0, TAU);
        c.fill();
        c.restore();
      }
    }

    function drawAlertBrackets(c, cx, by, size, alpha, hb) {
      const w = S.w;
      const off = Math.min(w * 0.37, size * 2.45 + 24);
      const span = size * 0.62;
      const a = clamp(alpha) * (0.45 + 0.45 * hb);
      c.save();
      c.globalAlpha = a;
      c.strokeStyle = '#ff6a4a';
      c.lineWidth = Math.max(3, size * 0.075);
      c.lineCap = 'round';
      c.lineJoin = 'round';
      c.shadowColor = 'rgba(255, 80, 50, .9)';
      c.shadowBlur = 14;
      for (const dir of [-1, 1]) {
        const x = cx + dir * off;
        c.beginPath();
        c.moveTo(x + dir * span * 0.42, by - span);
        c.lineTo(x - dir * span * 0.28, by);
        c.lineTo(x + dir * span * 0.42, by + span);
        c.stroke();
      }
      c.restore();
    }

    function drawGoRays(c, cx, by, w, h, now, tGo) {
      const fade = clamp(1 - (tGo - 120) / 520);
      if (fade <= 0.01) return;
      const R = Math.max(w, h) * 0.72;
      c.save();
      c.translate(cx, by);
      c.rotate(now * 0.00022);
      c.globalCompositeOperation = 'lighter';
      for (let i = 0; i < 14; i += 1) {
        const a = (i / 14) * TAU;
        const half = 0.09 + 0.03 * hash(i + 3);
        c.fillStyle = `rgba(170, 255, 110, ${0.11 * fade})`;
        c.beginPath();
        c.moveTo(0, 0);
        c.lineTo(Math.cos(a - half) * R, Math.sin(a - half) * R);
        c.lineTo(Math.cos(a + half) * R, Math.sin(a + half) * R);
        c.closePath();
        c.fill();
      }
      c.restore();
    }

    function drawBolts(c, cx, by, size, w, tGo, alpha) {
      const xOff = Math.min(w * 0.38, size * 1.25 + 34);
      const hgt = size * 1.15;
      const blink = 0.66 + 0.34 * Math.sin(tGo * 0.03);
      c.save();
      c.globalAlpha = clamp(alpha) * blink;
      c.globalCompositeOperation = 'lighter';
      c.lineJoin = 'round';
      c.lineCap = 'round';
      for (const dir of [-1, 1]) {
        const bx = cx + dir * xOff;
        const pts = [];
        const n = 6;
        for (let i = 0; i <= n; i += 1) {
          const ty = -hgt / 2 + (hgt * i) / n;
          const jx = (i === 0 || i === n ? 0 : (hash(i * 3.7 + dir * 2.1 + Math.floor(tGo / 90)) - 0.5) * size * 0.5);
          pts.push([bx + dir * (size * 0.14) + jx * (i % 2 === 0 ? 0.7 : 1), by + ty]);
        }
        c.shadowColor = 'rgba(160, 255, 100, .95)';
        c.shadowBlur = 22;
        c.strokeStyle = 'rgba(214, 255, 160, .92)';
        c.lineWidth = Math.max(3, size * 0.055);
        c.beginPath();
        c.moveTo(pts[0][0], pts[0][1]);
        for (let i = 1; i < pts.length; i += 1) c.lineTo(pts[i][0], pts[i][1]);
        c.stroke();
        c.shadowBlur = 0;
        c.strokeStyle = 'rgba(255, 255, 240, .95)';
        c.lineWidth = Math.max(1.2, size * 0.016);
        c.stroke();
      }
      c.restore();
    }

    function drawOverWorld(c, now) {
      if (S.phase !== 'over') return;
      const wSlot = S.over && (S.over.winner === 0 || S.over.winner === 1) ? S.over.winner : null;
      const rgb = wSlot == null ? [255, 210, 130] : P_RGB[wSlot];
      const tOver = now - S.overAt;
      const appear = easeOutCubic(clamp(tOver / 600));
      const cx = wSlot == null ? L.w * 0.5 : L.chars[wSlot].x;
      const cy = L.feetY - L.charH * 0.56;
      c.save();
      c.globalCompositeOperation = 'lighter';
      // 背后旋转光扇
      c.translate(cx, cy);
      c.rotate(now * 0.00016);
      const R = L.charH * 2.7;
      for (let i = 0; i < 12; i += 1) {
        const a = (i / 12) * TAU;
        const half = 0.12 + 0.03 * hash(i + 4);
        const g = c.createRadialGradient(0, 0, L.charH * 0.2, 0, 0, R);
        g.addColorStop(0, rgba(rgb, 0.24 * appear));
        g.addColorStop(0.6, rgba(rgb, 0.08 * appear));
        g.addColorStop(1, rgba(rgb, 0));
        c.fillStyle = g;
        c.beginPath();
        c.moveTo(0, 0);
        c.lineTo(Math.cos(a - half) * R, Math.sin(a - half) * R);
        c.lineTo(Math.cos(a + half) * R, Math.sin(a + half) * R);
        c.closePath();
        c.fill();
      }
      c.restore();
      // 地面金色聚光
      if (wSlot != null) {
        c.save();
        c.globalCompositeOperation = 'lighter';
        const g = c.createRadialGradient(cx, L.feetY + 4, 0, cx, L.feetY + 4, L.charH * 0.8);
        g.addColorStop(0, rgba(rgb, 0.3 * appear));
        g.addColorStop(1, rgba(rgb, 0));
        c.fillStyle = g;
        c.beginPath();
        c.ellipse(cx, L.feetY + 4, L.charH * 0.8, L.charH * 0.18, 0, 0, TAU);
        c.fill();
        c.restore();
      }
    }

    function drawScreenFx(c, now) {
      const w = S.w;
      const h = S.h;
      if (!w || !h) return;
      c.save();
      c.setTransform(S.dpr, 0, 0, S.dpr, 0, 0);
      const cx = w * 0.5;
      const cy = h * 0.5;
      const edge = Math.max(w, h) * 0.74;
      if (S.phase === 'armed') {
        const pulse = S.heartPulse;
        const rg = c.createRadialGradient(cx, cy, Math.min(w, h) * 0.28, cx, cy, edge);
        rg.addColorStop(0, 'rgba(255,60,40,0)');
        rg.addColorStop(0.62, `rgba(255,60,40,${0.08 + 0.09 * pulse})`);
        rg.addColorStop(1, `rgba(255,40,30,${0.3 + 0.22 * pulse})`);
        c.fillStyle = rg;
        c.fillRect(0, 0, w, h);
        // 上下红色警戒线
        const barA = 0.16 + 0.18 * pulse;
        const tg = c.createLinearGradient(0, 0, 0, h * 0.09);
        tg.addColorStop(0, `rgba(255,80,56,${barA})`);
        tg.addColorStop(1, 'rgba(255,80,56,0)');
        c.fillStyle = tg;
        c.fillRect(0, 0, w, h * 0.09);
        const bg = c.createLinearGradient(0, h, 0, h * 0.91);
        bg.addColorStop(0, `rgba(255,80,56,${barA * 0.8})`);
        bg.addColorStop(1, 'rgba(255,80,56,0)');
        c.fillStyle = bg;
        c.fillRect(0, h * 0.91, w, h * 0.09);
      } else if (S.phase === 'go') {
        const tGo = now - S.phaseStart;
        const flashA = Math.max(0, 1 - tGo / 300);
        if (flashA > 0) {
          c.fillStyle = `rgba(214, 255, 172, ${0.5 * flashA})`;
          c.fillRect(0, 0, w, h);
        }
        const rg = c.createRadialGradient(cx, cy, Math.min(w, h) * 0.3, cx, cy, edge);
        rg.addColorStop(0, 'rgba(140,255,90,0)');
        rg.addColorStop(0.64, 'rgba(140,255,90,.1)');
        rg.addColorStop(1, 'rgba(120,255,80,.36)');
        c.fillStyle = rg;
        c.fillRect(0, 0, w, h);
      } else if (S.phase === 'ready') {
        const rg = c.createRadialGradient(cx, cy, Math.min(w, h) * 0.34, cx, cy, edge);
        rg.addColorStop(0, 'rgba(255,181,71,0)');
        rg.addColorStop(1, 'rgba(255,160,70,.15)');
        c.fillStyle = rg;
        c.fillRect(0, 0, w, h);
      } else if (S.phase === 'result' && S.cine) {
        const t = now - S.resultAt;
        if (S.cine.kind === 'shot') {
          // 慢镜头：速度线 + 压暗边角
          const s = clamp(1 - Math.abs((t - 350) / 330));
          if (s > 0.01 && !S.reduced) {
            c.save();
            c.globalCompositeOperation = 'lighter';
            c.lineCap = 'round';
            for (let i = 0; i < 26; i += 1) {
              const a = hash(i * 2.17 + 1.3) * TAU + 0.11;
              const inner = Math.min(w, h) * (0.5 + hash(i + 31) * 0.14);
              const outer = Math.max(w, h) * (0.62 + hash(i + 71) * 0.22);
              c.strokeStyle = `rgba(255, 240, 210, ${0.1 * s})`;
              c.lineWidth = 1 + hash(i + 5) * 2.4;
              c.beginPath();
              c.moveTo(cx + Math.cos(a) * inner, cy + Math.sin(a) * inner);
              c.lineTo(cx + Math.cos(a) * outer, cy + Math.sin(a) * outer);
              c.stroke();
            }
            c.restore();
          }
          const rg = c.createRadialGradient(cx, cy, Math.min(w, h) * 0.3, cx, cy, edge);
          rg.addColorStop(0, 'rgba(255,180,110,0)');
          rg.addColorStop(1, `rgba(255,150,90,${0.1 + 0.14 * s})`);
          c.fillStyle = rg;
          c.fillRect(0, 0, w, h);
        } else if (S.cine.kind === 'false') {
          const a = 0.14 + Math.max(0, 1 - t / 700) * 0.28;
          const rg = c.createRadialGradient(cx, cy, Math.min(w, h) * 0.26, cx, cy, edge);
          rg.addColorStop(0, 'rgba(255,50,40,0)');
          rg.addColorStop(1, `rgba(255,40,36,${a})`);
          c.fillStyle = rg;
          c.fillRect(0, 0, w, h);
        }
      } else if (S.phase === 'over') {
        const wSlot = S.over && (S.over.winner === 0 || S.over.winner === 1) ? S.over.winner : null;
        const wc = wSlot == null ? [255, 200, 120] : P_RGB[wSlot];
        const a = easeOutCubic(clamp((now - S.overAt) / 600));
        const rg = c.createRadialGradient(cx, cy, Math.min(w, h) * 0.26, cx, cy, edge);
        rg.addColorStop(0, rgba(wc, 0));
        rg.addColorStop(0.6, rgba(wc, 0.1 * a));
        rg.addColorStop(1, rgba(wc, 0.34 * a));
        c.fillStyle = rg;
        c.fillRect(0, 0, w, h);
        const top = c.createLinearGradient(0, 0, 0, h * 0.5);
        top.addColorStop(0, `rgba(255,190,100,${0.2 * a})`);
        top.addColorStop(1, 'rgba(255,190,100,0)');
        c.fillStyle = top;
        c.fillRect(0, 0, w, h * 0.5);
      }
      // 通用暗角
      const vg = c.createRadialGradient(cx, h * 0.5, Math.min(w, h) * 0.36, cx, h * 0.5, Math.max(w, h) * 0.74);
      vg.addColorStop(0, 'rgba(0,0,0,0)');
      vg.addColorStop(0.72, 'rgba(4,2,10,.26)');
      vg.addColorStop(1, 'rgba(4,2,10,.62)');
      c.fillStyle = vg;
      c.fillRect(0, 0, w, h);
      // 闪光
      if (S.flash) {
        const p = (now - S.flash.at) / S.flash.dur;
        if (p >= 0 && p < 1) {
          c.fillStyle = rgba(S.flash.rgb, S.flash.alpha * Math.pow(1 - p, 1.6));
          c.fillRect(0, 0, w, h);
        } else if (p >= 1) {
          S.flash = null;
        }
      }
      // 胶片颗粒
      if (noiseCanvas) {
        try {
          if (!noisePattern) noisePattern = c.createPattern(noiseCanvas, 'repeat');
          if (noisePattern) {
            const step = Math.floor(now / 90);
            const ox = Math.floor(hash(step * 1.31) * 128);
            const oy = Math.floor(hash(step * 2.73 + 7) * 128);
            c.save();
            c.globalAlpha = 0.065;
            c.translate(-ox, -oy);
            c.fillStyle = noisePattern;
            c.fillRect(ox, oy, w + 128, h + 128);
            c.restore();
          }
        } catch (_) {
          /* ignore */
        }
      }
      c.restore();
    }

    /* ----------------------------- 大字横幅 ----------------------------- */
    function drawBanner(c, now) {
      if (!L) return;
      const w = S.w;
      const h = S.h;
      c.save();
      c.setTransform(S.dpr, 0, 0, S.dpr, 0, 0);
      const cx = w * 0.5;
      const by = L.bannerY;
      const maxW = w * (L.portrait ? 0.9 : 0.88);
      const tPhase = now - S.phaseStart;

      if (S.phase === 'boot') {
        const title = '闪电拔枪';
        const ts = fitSize(c, title, Math.min(w * 0.17, h * 0.15), maxW * 0.86);
        heroText(c, 'Q U I C K   D R A W', cx, by - ts * 0.78, {
          size: Math.max(12, Math.min(w * 0.03, 24)),
          fill: '#ffd27a',
          weight: 800,
          shadow: false,
        });
        heroText(c, title, cx, by, {
          size: ts,
          stops: [
            [0, '#fff7e6'],
            [0.55, '#ffd27a'],
            [1, '#ff8a3c'],
          ],
          glow: 'rgba(255,150,70,.85)',
          glowBlur: 28,
          outline: Math.max(6, ts * 0.08),
        });
        const sub = '先赢 3 回合 · 绿字「开火!」才准拔枪';
        heroText(c, sub, cx, by + ts * 0.8, {
          size: fitSize(c, sub, Math.min(w * 0.038, 20), maxW, 800),
          fill: 'rgba(255,244,230,.92)',
          weight: 800,
          shadow: true,
        });
        c.restore();
        return;
      }

      if (S.phase === 'intro') {
        const isReplay = S.replay > 0;
        const tIn = clamp(tPhase / 220);
        const outP = S.phaseDur > 0 ? clamp((tPhase - (S.phaseDur - 150)) / 150) : 0;
        const alpha = clamp(tPhase / 110) * (1 - outP);
        const sc = lerp(1.5, 1, easeOutCubic(tIn)) * (1 - 0.04 * outP);
        const rot = lerp(-0.06, -0.012, easeOutCubic(tIn));
        let main = `ROUND ${S.round}`;
        let kicker = `QUICK DRAW · 第 ${S.round} 回合`;
        let sub = S.decider ? '决胜局 · 闪电局 — 蓄势更短，别眨眼' : INTRO_TAGS[(Math.max(1, S.round) - 1) % INTRO_TAGS.length];
        if (S.round === 1 && !S.decider) sub = '先赢 3 回合 · 绿字「开火!」才准拔枪';
        if (S.s2 && S.rule) {
          const rk = S.rule.key;
          const tag = {
            standard: S.round === 1 ? '标准局 · 先到 5 分 · 7 回合赛制' : '标准局 · 本回合 1 分',
            double: '双枪局 · 开火后连按两次（间隔 ≤0.5s）',
            silent: '静音局 · 只看绿字「开火!」，没有提示音',
            bounty: '赏金局 · 本回合值 2 分！',
            crosswind: '逆风局 · 蓄势更短、假动作更密',
            bountyFinal: '赏金决胜局 · 值 2 分 · 一枪定江山',
          }[rk] || '深水对决';
          sub = tag;
          kicker = `QUICK DRAW · 第 ${S.round} 回合 · ${S.rule.en || ''}`;
        }
        if (isReplay) {
          main = '重赛!';
          kicker = `ROUND ${S.round} · AGAIN`;
          sub = S.s2 && S.rule ? `${S.rule.name} · 重新来过` : '同时拔枪 / 超时不算 · 重新来过';
        }
        const size = fitSize(c, main, Math.min(w * 0.2, h * 0.2), maxW);
        // 背后暗带
        const band = c.createLinearGradient(0, by - size * 1.1, 0, by + size * 1.15);
        band.addColorStop(0, 'rgba(6,4,12,0)');
        band.addColorStop(0.32, `rgba(6,4,12,${0.44 * alpha})`);
        band.addColorStop(0.78, `rgba(6,4,12,${0.44 * alpha})`);
        band.addColorStop(1, 'rgba(6,4,12,0)');
        c.fillStyle = band;
        c.fillRect(0, by - size * 1.2, w, size * 2.4);
        drawBadgeStars(c, cx, by, size, alpha, S.round);
        heroText(c, kicker, cx, by - size * 0.72, {
          size: Math.max(11, Math.min(w * 0.028, 19)),
          fill: '#ffd27a',
          weight: 800,
          alpha: alpha * 0.95,
          rot: -0.012,
        });
        heroText(c, main, cx, by, {
          size,
          stops: [
            [0, '#fffaf0'],
            [0.5, '#ffd27a'],
            [1, '#ff8a3c'],
          ],
          glow: 'rgba(255,140,60,.9)',
          glowBlur: 28,
          outline: Math.max(6, size * 0.075),
          alpha,
          scale: sc,
          rot,
        });
        heroText(c, sub, cx, by + size * 0.74, {
          size: fitSize(c, sub, Math.min(w * 0.042, 22), maxW, 800),
          fill: '#fff1dc',
          weight: 800,
          alpha: alpha * 0.95,
          rot: -0.008,
        });
        c.restore();
        return;
      }

      if (S.phase === 'ready') {
        const outP = S.phaseDur > 0 ? clamp((tPhase - (S.phaseDur - 140)) / 140) : 0;
        const alpha = clamp(tPhase / 140) * (1 - outP);
        const main = '准备…';
        const size = fitSize(c, main, Math.min(w * 0.17, h * 0.16), maxW * 0.82);
        const pulse = 1 + 0.018 * Math.sin(now * 0.008);
        const band = c.createLinearGradient(0, by - size, 0, by + size);
        band.addColorStop(0, 'rgba(8,5,12,0)');
        band.addColorStop(0.4, `rgba(8,5,12,${0.36 * alpha})`);
        band.addColorStop(0.8, `rgba(8,5,12,${0.36 * alpha})`);
        band.addColorStop(1, 'rgba(8,5,12,0)');
        c.fillStyle = band;
        c.fillRect(0, by - size * 1.2, w, size * 2.4);
        heroText(c, S.decider ? 'FINAL ROUND · 闪电局' : `ROUND ${S.round} · GET READY`, cx, by - size * 0.82, {
          size: Math.max(11, Math.min(w * 0.028, 19)),
          fill: 'rgba(255,214,140,.92)',
          weight: 800,
          alpha: alpha * 0.9,
        });
        heroText(c, main, cx, by, {
          size,
          stops: [
            [0, '#fff3d6'],
            [0.55, '#ffcf7d'],
            [1, '#ff9a45'],
          ],
          glow: 'rgba(255,170,80,.82)',
          glowBlur: 26,
          outline: Math.max(5, size * 0.07),
          alpha,
          scale: pulse,
        });
        const sub =
          S.s2 && S.rule
            ? S.rule.double
              ? '手放到枪上 · 开火后要连按两次'
              : S.rule.silent
                ? '手放到枪上 · 这局没有提示音'
                : S.rule.points >= 2
                  ? `手放到枪上 · 本回合 ${S.rule.points} 分`
                  : '手放到枪上 · 还没开始'
            : '手放到枪上 · 还没开始';
        heroText(c, sub, cx, by + size * 0.78, {
          size: fitSize(c, sub, Math.min(w * 0.042, 22), maxW, 800),
          fill: '#ffe9c8',
          weight: 800,
          alpha: alpha * 0.92,
        });
        c.restore();
        return;
      }

      if (S.phase === 'armed') {
        const alphaIn = clamp(tPhase / 120);
        const main = '别动…';
        const size = fitSize(c, main, Math.min(w * 0.185, h * 0.175), maxW * 0.82);
        const hb = S.heartPulse;
        const sc = 1 + 0.035 * hb + 0.01 * Math.sin(now * 0.009);
        // 红色背光团
        const bg = c.createRadialGradient(cx, by, 10, cx, by, Math.max(w, h) * 0.44);
        bg.addColorStop(0, `rgba(255,60,40,${(0.16 + 0.1 * hb) * alphaIn})`);
        bg.addColorStop(0.55, `rgba(200,30,40,${0.05 * alphaIn})`);
        bg.addColorStop(1, 'rgba(200,30,40,0)');
        c.fillStyle = bg;
        c.fillRect(0, 0, w, h);
        heroText(c, S.s2 && S.rule ? `DON'T MOVE · ${S.rule.name}` : "DON'T MOVE", cx, by - size * 0.86, {
          size: Math.max(12, Math.min(w * 0.03, 22)),
          fill: '#ff8c72',
          weight: 800,
          alpha: alphaIn * (0.68 + 0.32 * hb),
        });
        heroText(c, main, cx, by, {
          size,
          stops: [
            [0, '#ffe2d8'],
            [0.42, '#ff7a5a'],
            [1, '#c81e2a'],
          ],
          glow: 'rgba(255,70,50,.92)',
          glowBlur: 30 + 14 * hb,
          outline: Math.max(6, size * 0.078),
          alpha: alphaIn,
          scale: sc,
          rot: -0.014,
        });
        let sub = '等绿字「开火!」· 提前按 = 抢跑判负';
        if (S.s2 && S.rule) {
          if (S.rule.double) sub = '等绿字「开火!」· 开火后连按两次';
          else if (S.rule.silent) sub = '等绿字「开火!」· 这局没有提示音';
          else if (S.rule.key === 'crosswind') sub = '等绿字「开火!」· 假动作更密';
          else if (S.rule.points >= 2) sub = `等绿字「开火!」· 本回合 ${S.rule.points} 分`;
        }
        heroText(c, sub, cx, by + size * 0.84, {
          size: fitSize(c, sub, Math.min(w * 0.044, 23), maxW, 800),
          fill: '#ffd9cf',
          weight: 800,
          alpha: alphaIn * 0.96,
          rot: -0.005,
        });
        drawAlertBrackets(c, cx, by, size, alphaIn, hb);
        c.restore();
        return;
      }

      if (S.phase === 'go') {
        const alpha = clamp(tPhase / 70);
        const pop = tPhase < 130 ? lerp(1.42, 1, easeOutCubic(tPhase / 130)) : 1;
        const main = '开火!';
        const size = fitSize(c, main, Math.min(w * 0.28, h * 0.26), maxW * 0.9);
        const breathe = 1 + 0.012 * Math.sin(now * 0.021);
        const late = clamp((tPhase - 1300) / 500);
        // 绿色爆发底光
        const bg = c.createRadialGradient(cx, by, 8, cx, by, Math.max(w, h) * 0.58);
        bg.addColorStop(0, `rgba(150,255,100,${0.24 + 0.1 * late})`);
        bg.addColorStop(0.5, 'rgba(110,240,90,.08)');
        bg.addColorStop(1, 'rgba(110,240,90,0)');
        c.fillStyle = bg;
        c.fillRect(0, 0, w, h);
        drawGoRays(c, cx, by, w, h, now, tPhase);
        drawBolts(c, cx, by, size, w, tPhase, alpha);
        heroText(c, S.s2 && S.rule ? `FIRE! · ${S.rule.name}` : 'FIRE!', cx, by - size * 0.88, {
          size: Math.max(14, Math.min(w * 0.036, 26)),
          fill: '#e6ffc0',
          weight: 800,
          alpha: alpha * 0.95,
          rot: -0.02,
        });
        heroText(c, main, cx, by, {
          size,
          stops: [
            [0, '#ffffff'],
            [0.35, '#e8ffb8'],
            [0.72, '#9dff5c'],
            [1, '#2fcf4c'],
          ],
          glow: 'rgba(160,255,100,.95)',
          glowBlur: 34 + 10 * Math.sin(now * 0.02),
          outline: Math.max(7, size * 0.08),
          alpha,
          scale: pop * breathe,
          rot: -0.015,
        });
        let sub;
        if (S.s2 && S.rule && S.rule.double) {
          const taps = S.attempt.taps || 0;
          sub = taps >= 2 ? '双枪完成！等裁判…' : taps === 1 ? '再来一下！连按两次！' : '连按两次！第二枪定胜负';
        } else if (S.s2 && S.rule && S.rule.silent) {
          sub = late > 0.35 ? '快开火！！没有声音！' : '没有声音！只看绿字！';
        } else {
          sub = late > 0.35 ? '快开火！！' : '现在！拔枪！';
        }
        heroText(c, sub, cx, by + size * 0.84, {
          size: fitSize(c, sub, Math.min(w * 0.052, 27), maxW, 900),
          fill: '#f2ffd9',
          weight: 900,
          alpha: alpha * 0.98,
          scale: 1 + (late > 0.35 ? 0.03 * Math.sin(now * 0.03) : 0),
        });
        c.restore();
        return;
      }

      if (S.phase === 'result') {
        drawResultBanner(c, now, tPhase, cx, by, w, h, maxW);
        c.restore();
        return;
      }

      if (S.phase === 'over') {
        drawOverShowcase(c, now, cx, by, w, h, maxW);
        c.restore();
        return;
      }
      c.restore();
    }

    function drawResultBanner(c, now, tPhase, cx, by, w, h, maxW) {
      const r = S.result;
      if (!r) return;
      const t = now - S.resultAt;
      const alphaIn = clamp(t / 140);
      const fadeOut = S.phaseDur > 0 ? 1 - 0.5 * clamp((t - (S.phaseDur - 180)) / 180) : 1;
      const A = alphaIn * fadeOut;
      const pop = t < 220 ? lerp(1.16, 1, easeOutCubic(t / 220)) : 1;
      const baseTitle = Math.min(w * 0.105, h * 0.1);
      const sc = Array.isArray(r.scores) ? r.scores : S.scores;
      let kicker = '';
      let title = '';
      let titleStops = [
        [0, '#fffaf0'],
        [0.5, '#ffd27a'],
        [1, '#ff8a3c'],
      ];
      let titleGlow = 'rgba(255,150,70,.9)';
      let line = '';
      let lineRgb = [255, 200, 130];
      let lineFill = '#fff4e0';
      let sub = '';
      const rx = Array.isArray(r.reactionMs) ? r.reactionMs : [];
      const rule = r.rule && typeof r.rule === 'object' ? r.rule : null;
      const isDouble = !!(rule && rule.double);
      let lineAlpha = 1;
      let subAlpha = 1;

      if (r.outcome === 'shot') {
        const wSlot = r.winner === 0 ? 0 : 1;
        const lSlot = 1 - wSlot;
        const col = P_COLORS[wSlot];
        const rgb = P_RGB[wSlot];
        kicker =
          (isDouble ? 'DOUBLE TAP' : 'HIT!') +
          ' · ' +
          (wSlot === mySlot ? 'YOU WIN THE ROUND' : 'RIVAL WINS THE ROUND');
        title = isDouble ? `${shortName(wSlot)} 双枪更快!` : `${shortName(wSlot)} 先拔枪!`;
        titleStops = [
          [0, '#fffaf0'],
          [0.48, col],
          [1, col],
        ];
        titleGlow = rgba(rgb, 0.92);
        line = isDouble
          ? `双枪完成 ${fmtMs(rx[wSlot])} · ${rx[lSlot] != null ? `对手 ${fmtMs(rx[lSlot])}` : '对手未完成'}`
          : `反应 ${fmtMs(rx[wSlot])} · ${rx[lSlot] != null ? `对手 ${fmtMs(rx[lSlot])}` : '对手没开火'}`;
        lineRgb = rgb;
        lineFill = '#fff6e6';
        sub = r.final
          ? `${sc[0]} : ${sc[1]} · 比赛结束`
          : `${sc[0]} : ${sc[1]} · 下一回合${wSlot === mySlot ? ' · 稳住' : ' · 追回来'}`;
      } else if (r.outcome === 'false-start') {
        const fSlot = r.loser === 0 ? 0 : 1;
        const wSlot = 1 - fSlot;
        const bf = Array.isArray(r.beforeGoMs) ? r.beforeGoMs[fSlot] : null;
        kicker = fSlot === mySlot ? 'FALSE START · 你抢跑了' : 'FALSE START · 对手抢跑了';
        title = '抢跑!';
        titleStops = [
          [0, '#fff1ea'],
          [0.42, '#ff8a6b'],
          [1, '#c81e2a'],
        ];
        titleGlow = 'rgba(255,80,56,.95)';
        line = `提前 ${fmtMs(bf)} 扣了扳机`;
        lineRgb = [255, 110, 84];
        lineFill = '#ffe2d8';
        sub = r.final
          ? `${shortName(wSlot)} 收下回合 · ${sc[0]} : ${sc[1]} · 比赛结束`
          : `${shortName(wSlot)} 收下回合 · ${sc[0]} : ${sc[1]}`;
      } else if (r.outcome === 'simul') {
        kicker = 'SIMULTANEOUS · 差不到 40ms';
        title = '同时拔枪!';
        titleStops = [
          [0, '#fffbea'],
          [0.5, '#ffd27a'],
          [1, '#ff8a3c'],
        ];
        titleGlow = 'rgba(255,180,90,.92)';
        line = `${fmtMs(rx[0])} vs ${fmtMs(rx[1])}${r.deltaMs != null ? ` · 只差 ${Math.round(Number(r.deltaMs))}ms` : ''}`;
        lineRgb = [255, 196, 110];
        lineFill = '#fff4e0';
        sub = '双方都不算 · 本回合重赛';
      } else {
        kicker = isDouble ? 'TOO SLOW · 没人完成双枪' : 'TOO SLOW · 谁都没动';
        title = '都慢了半拍…';
        titleStops = [
          [0, '#fff7ea'],
          [0.5, '#ffd9a0'],
          [1, '#c98a4a'],
        ];
        titleGlow = 'rgba(255,170,90,.7)';
        line = isDouble ? '2.5 秒过去，谁都没完成双枪' : '2.5 秒过去，谁都没拔枪';
        lineRgb = [255, 170, 100];
        lineFill = '#f6e7d2';
        sub = '本回合重赛';
      }

      // 本回合新达成的赏金目标（s2）
      let bountyLine = '';
      if (S.s2 && Array.isArray(r.bountyEarned)) {
        const parts = [];
        for (let s = 0; s < 2; s += 1) {
          const arr = Array.isArray(r.bountyEarned[s]) ? r.bountyEarned[s] : [];
          for (const id of arr) parts.push(`${shortName(s)}·${S2_BOUNTY_NAMES[id] || id}`);
        }
        if (parts.length) bountyLine = `★ 赏金达成：${parts.join(' / ')}`;
      }

      lineAlpha = clamp((t - 50) / 160);
      subAlpha = clamp((t - 140) / 200);
      const titleSize = fitSize(c, title, baseTitle, maxW);
      const kickerSize = Math.max(10, Math.min(w * 0.026, 18));
      const lineSize = fitSize(c, line, Math.min(w * 0.052, h * 0.058), maxW, 900);
      const subSize = fitSize(c, sub, Math.min(w * 0.036, 19), maxW, 800);
      const bountySize = bountyLine ? fitSize(c, bountyLine, Math.min(w * 0.036, 19), maxW, 800) : 0;
      const kickerY = by - titleSize * 0.84;
      const lineY = by + titleSize * 0.95;
      const subY = lineY + lineSize * 1.04 + 2;
      const bountyY = subY + subSize * 1.55;

      // 暗带
      const bandBottom = (bountyLine ? bountyY + 22 : subY + 26);
      const band = c.createLinearGradient(0, by - titleSize * 1.15, 0, bandBottom);
      band.addColorStop(0, 'rgba(6,4,12,0)');
      band.addColorStop(0.3, `rgba(6,4,12,${0.46 * A})`);
      band.addColorStop(0.82, `rgba(6,4,12,${0.46 * A})`);
      band.addColorStop(1, 'rgba(6,4,12,0)');
      c.fillStyle = band;
      c.fillRect(0, by - titleSize * 1.25, w, bandBottom - by + titleSize * 1.6);

      heroText(c, kicker, cx, kickerY, {
        size: kickerSize,
        fill: '#ffe2b0',
        weight: 800,
        alpha: A,
        rot: -0.008,
      });
      heroText(c, title, cx, by, {
        size: titleSize,
        stops: titleStops,
        glow: titleGlow,
        glowBlur: 28,
        outline: Math.max(5, titleSize * 0.08),
        alpha: A,
        scale: pop,
        rot: -0.012,
      });
      heroText(c, line, cx, lineY, {
        size: lineSize,
        fill: lineFill,
        glow: rgba(lineRgb, 0.82),
        glowBlur: 16,
        outline: Math.max(4, lineSize * 0.09),
        alpha: A * lineAlpha,
        scale: t < 320 ? lerp(0.86, 1, easeOutCubic(clamp((t - 50) / 250))) : 1,
      });
      heroText(c, sub, cx, subY, {
        size: subSize,
        fill: 'rgba(255,244,230,.92)',
        weight: 800,
        alpha: A * subAlpha,
        shadow: true,
      });
      if (bountyLine) {
        heroText(c, bountyLine, cx, bountyY, {
          size: bountySize,
          fill: '#ffe2a6',
          weight: 800,
          alpha: A * subAlpha,
          glow: 'rgba(255,180,80,.6)',
          glowBlur: 12,
          shadow: true,
        });
      }
    }

    function drawOverShowcase(c, now, cx, by, w, h, maxW) {
      const t = now - S.overAt;
      const alphaIn = clamp(t / 260);
      const pop = t < 520 ? lerp(1.3, 1, easeOutCubic(clamp(t / 520))) : 1;
      const wSlot = S.over && (S.over.winner === 0 || S.over.winner === 1) ? S.over.winner : null;
      const col = wSlot == null ? C.amberHot : P_COLORS[wSlot];
      const rgb = wSlot == null ? [255, 210, 130] : P_RGB[wSlot];
      const title = wSlot == null ? '势均力敌' : `${shortName(wSlot)} 获胜!`;
      const kicker =
        wSlot == null ? 'DRAW · 平局' : wSlot === mySlot ? 'WINNER · 你赢了！' : 'WINNER · 对手赢了';
      const stats = S.over && S.over.stats && typeof S.over.stats === 'object' ? S.over.stats : null;
      const sc = Array.isArray(S.scores) ? S.scores : [0, 0];
      const summary = stats && typeof stats.summary === 'string' && stats.summary ? stats.summary : `${sc[0]} : ${sc[1]}`;
      const sub = `${summary} · ${wSlot === mySlot ? '今晚的碗归你了' : wSlot == null ? '握手言和' : '下一局赢回来'}`;
      const titleSize = fitSize(c, title, Math.min(w * 0.16, h * 0.15), maxW);
      const kickerSize = Math.max(12, Math.min(w * 0.032, 22));
      const subSize = fitSize(c, sub, Math.min(w * 0.05, 24), maxW, 800);
      const subY = by + titleSize * 0.8;
      let bountyLine = '';
      if (stats && Array.isArray(stats.bountyCounts)) {
        bountyLine = `赏金目标 · ${shortName(0)} ${stats.bountyCounts[0]}/4 · ${shortName(1)} ${stats.bountyCounts[1]}/4`;
      }

      // 暗带
      const band = c.createLinearGradient(0, by - titleSize * 1.1, 0, subY + (bountyLine ? 96 : 64));
      band.addColorStop(0, 'rgba(6,4,12,0)');
      band.addColorStop(0.3, `rgba(6,4,12,${0.46 * alphaIn})`);
      band.addColorStop(0.85, `rgba(6,4,12,${0.4 * alphaIn})`);
      band.addColorStop(1, 'rgba(6,4,12,0)');
      c.fillStyle = band;
      c.fillRect(0, by - titleSize * 1.2, w, subY - by + titleSize * 1.6 + (bountyLine ? 104 : 72));

      // 两侧金星
      const sr = Math.min(titleSize * 0.34, w * 0.06);
      const sx = Math.min(w * 0.36, titleSize * 2.6 + sr);
      for (const dir of [-1, 1]) {
        const px = cx + dir * sx;
        c.save();
        c.translate(px, by - titleSize * 0.2);
        c.rotate(now * 0.0009 * dir);
        c.globalAlpha = alphaIn * (0.68 + 0.28 * Math.sin(now * 0.004 + dir));
        c.fillStyle = '#ffd27a';
        c.shadowColor = rgba(rgb, 0.9);
        c.shadowBlur = 18;
        starPath(c, 0, 0, 5, sr, sr * 0.42, 0);
        c.fill();
        c.restore();
      }

      heroText(c, kicker, cx, by - titleSize * 0.86, {
        size: kickerSize,
        fill: '#ffe4b4',
        weight: 800,
        alpha: alphaIn,
        rot: -0.01,
        glow: rgba(rgb, 0.55),
        glowBlur: 12,
      });
      heroText(c, title, cx, by, {
        size: titleSize,
        stops: [
          [0, '#fffdf6'],
          [0.45, col],
          [1, col],
        ],
        glow: rgba(rgb, 0.95),
        glowBlur: 34,
        outline: Math.max(6, titleSize * 0.08),
        alpha: alphaIn,
        scale: pop,
        rot: -0.012,
      });
      heroText(c, sub, cx, subY, {
        size: subSize,
        fill: '#fff2dc',
        weight: 800,
        alpha: alphaIn * 0.95,
        shadow: true,
      });
      let statLine = '';
      if (stats) {
        const f = Array.isArray(stats.fastestMs) ? stats.fastestMs : [];
        const av = Array.isArray(stats.avgMs) ? stats.avgMs : [];
        const parts = [];
        for (let s = 0; s < 2; s += 1) {
          if (f[s] != null || av[s] != null) {
            parts.push(`${shortName(s)} 最快${fmtMs(f[s])} / 平均${fmtMs(av[s])}`);
          }
        }
        statLine = parts.join('  ·  ');
      }
      if (statLine) {
        const st = fitSize(c, statLine, Math.min(w * 0.032, 19), maxW, 800);
        heroText(c, statLine, cx, subY + Math.max(26, subSize * 1.25), {
          size: st,
          fill: 'rgba(255,236,206,.9)',
          weight: 800,
          alpha: alphaIn * 0.9,
          shadow: true,
        });
      }
      if (bountyLine) {
        const bt = fitSize(c, bountyLine, Math.min(w * 0.034, 19), maxW, 800);
        heroText(c, bountyLine, cx, subY + Math.max(26, subSize * 1.25) + (statLine ? 26 : 0), {
          size: bt,
          fill: '#ffe2a6',
          weight: 800,
          alpha: alphaIn * 0.95,
          glow: 'rgba(255,180,80,.55)',
          glowBlur: 10,
          shadow: true,
        });
      }
    }

    /* =====================================================================
     * 10. 每帧更新 / 渲染
     * ===================================================================== */
    function updateCamera(now, dt) {
      const cam = S.cam;
      const w = L.w;
      const h = L.h;
      let targetZoom = 1.02;
      let targetFx = w * 0.5;
      let targetFy = L.horizon - h * 0.06;
      let targetBias = 0;
      const tPhase = now - S.phaseStart;
      if (S.phase === 'boot') {
        targetZoom = 1.025 + 0.008 * Math.sin(now * 0.0006);
        targetFy = L.horizon - h * 0.05;
      } else if (S.phase === 'intro') {
        const p = easeOutCubic(clamp(tPhase / 800));
        targetZoom = lerp(1.0, 1.02, p);
        targetFy = L.horizon - h * 0.062;
      } else if (S.phase === 'ready') {
        targetZoom = 1.035;
        targetFy = L.horizon - h * 0.072;
      } else if (S.phase === 'armed') {
        targetZoom = 1.036 + 0.042 * (1 - Math.exp(-Math.max(0, tPhase) / 1700)) + S.heartPulse * 0.006;
        targetFy = L.horizon - h * 0.084;
      } else if (S.phase === 'go') {
        targetZoom = 1.085 + 0.008 * clamp(tPhase / 160);
        targetFy = L.horizon - h * 0.09;
      } else if (S.phase === 'result') {
        const r = S.result;
        let bias = 0;
        if (r) {
          if (r.outcome === 'shot') bias = r.winner === 0 ? -1 : 1;
          else if (r.outcome === 'false-start') bias = r.winner === 0 ? -1 : 1;
        }
        targetZoom = 1.085 + 0.02 * easeOutCubic(clamp(tPhase / 420));
        targetBias = bias * w * 0.02;
        targetFy = L.horizon - h * 0.086;
      } else if (S.phase === 'over') {
        const wSlot = S.over && (S.over.winner === 0 || S.over.winner === 1) ? S.over.winner : null;
        const bias = wSlot === 0 ? -1 : wSlot === 1 ? 1 : 0;
        targetZoom = 1.09 + 0.015 * easeOutCubic(clamp(tPhase / 900));
        targetBias = bias * w * 0.022;
        targetFy = L.horizon - h * 0.076;
      }
      // 竖屏人物几乎贴边：压缩推镜/偏移，避免把角色推出画面
      if (L.portrait) {
        targetZoom = 1 + (targetZoom - 1) * 0.18;
        targetBias *= 0.18;
      }
      targetFx = w * 0.5 + targetBias;
      targetFx = clamp(targetFx, w * (0.5 - 0.5 / targetZoom + 0.004), w * (0.5 + 0.5 / targetZoom - 0.004));
      targetFy = clamp(targetFy, h * (0.5 / targetZoom + 0.002), h - h * (0.5 / targetZoom) - 0.002);
      const k = 1 - Math.exp(-dt * 5.2);
      cam.zoom += (targetZoom - cam.zoom) * k;
      cam.fx += (targetFx - cam.fx) * k;
      cam.fy += (targetFy - cam.fy) * k;
      cam.shake *= Math.exp(-dt * 8.5);
      if (cam.shake < 0.06) cam.shake = 0;
      const amp = cam.shake;
      cam.sx = (Math.sin(now * 0.071) + Math.sin(now * 0.133 + 1.3) * 0.6) * amp * 0.7;
      cam.sy = (Math.cos(now * 0.093) + Math.sin(now * 0.161 + 0.4) * 0.6) * amp * 0.5;
    }

    function updateAnim(now, dt) {
      // Season 2 握手重试 / 经典模式兜底
      if (!S.s2) {
        if (S.modeRequested && !S.modeGaveUp) {
          if (S.phase === 'armed' || S.phase === 'go' || S.phase === 'result' || S.phase === 'over') {
            S.modeGaveUp = true;
          } else if (
            S.modeTries < S2_MODE_MAX_TRIES &&
            (S.phase === 'intro' || S.phase === 'ready') &&
            S.round === 1 &&
            now - S.modeReqAt > S2_MODE_RETRY_MS
          ) {
            requestS2();
          }
        }
      }
      updateCamera(now, dt);
      updateParts(dt);
      // 浮尘
      for (const m of S.motes) {
        m.x += m.vx * dt;
        m.y += m.vy * dt;
        if (m.x < -24) m.x = S.w + 20;
        if (m.y < L.horizon - S.h * 0.22) {
          m.y = S.h + 8;
          m.x = Math.random() * S.w;
        }
        if (m.y > S.h + 30) {
          m.y = L.horizon - S.h * 0.05 + Math.random() * S.h * 0.18;
          m.x = S.w + 10;
        }
      }
      // 心跳衰减
      S.heartPulse *= Math.exp(-dt * 4.8);
      if (S.heartPulse < 0.004) S.heartPulse = 0;
      if (S.phase === 'armed') {
        const tPhase = now - S.phaseStart;
        if (tPhase >= S.heartNext) {
          const base = S.decider ? 560 : 640;
          const minI = S.decider ? 300 : 320;
          const interval = clamp(base - tPhase * 0.1, minI, base);
          S.heartPulse = 1;
          sfx('heartbeat', { gain: 0.5 + 0.12 * clamp(tPhase / 2400), rate: 1 });
          S.heartNext = tPhase + interval;
        }
      } else if (S.phase !== 'ready' && S.phase !== 'intro' && S.phase !== 'boot') {
        S.heartPulse = 0;
      }
      // 清理过期假动作视觉
      if (S.feints.length) {
        S.feints = S.feints.filter((f) => now - f.start <= f.dur + 40);
      }
      if (S.feintSign && now - S.feintSign.start > S.feintSign.dur) S.feintSign = null;
      // 调试/测试钩子：当前正在演的假动作种类（供 E2E 截图用；不影响玩法）
      try {
        const curFeint = S.feints.find((f) => !f.ambient && now - f.start <= f.dur);
        if (curFeint) {
          if (root.dataset.feint !== curFeint.kind) root.dataset.feint = curFeint.kind;
        } else if (root.dataset.feint) {
          delete root.dataset.feint;
        }
      } catch (_) {
        /* ignore */
      }
      // 结算高光：金色彩带/纸屑
      if (S.phase === 'over' && !S.reduced && S.over && S.parts.length < 170) {
        S.confettiAcc = (S.confettiAcc || 0) + dt;
        let guard = 0;
        while (S.confettiAcc > 0.075 && guard < 4) {
          S.confettiAcc -= 0.075;
          guard += 1;
          const rgbc = [P_RGB[0], P_RGB[1], [255, 181, 71], [255, 244, 230]][Math.floor(Math.random() * 4)];
          spawnPart({
            kind: 'confetti',
            x: Math.random() * L.w,
            y: -20 - Math.random() * 40,
            vx: (Math.random() - 0.5) * 60 - 16,
            vy: 52 + Math.random() * 100,
            g: 26,
            drag: 0.5,
            rot: Math.random() * TAU,
            vr: (Math.random() - 0.5) * 9,
            size: 2.4 + Math.random() * 3.4,
            rgb: rgbc,
            alpha: 0.92,
            life: 2.6 + Math.random() * 1.6,
          });
        }
      }
    }

    function render(now) {
      if (!L || !backdrop || !cvs) return;
      const c = cvs;
      c.setTransform(S.dpr, 0, 0, S.dpr, 0, 0);
      c.globalAlpha = 1;
      c.globalCompositeOperation = 'source-over';
      c.fillStyle = '#070510';
      c.fillRect(0, 0, S.w, S.h);
      c.save();
      applyCamera(c);
      c.drawImage(backdrop, 0, 0, S.w, S.h);
      drawSkyDynamic(c, now);
      drawWind(c, now);
      drawMotes(c, now);
      drawOverWorld(c, now);
      drawFeintsBack(c, now);
      drawCharacters(c, now);
      drawFeintsFront(c, now);
      drawShotFx(c, now);
      drawCharacterLabels(c, now);
      drawParts(c, now);
      c.restore();
      drawScreenFx(c, now);
      drawBanner(c, now);
    }

    function frame(now) {
      if (S.destroyed) return;
      if (!S.visible) {
        S.raf = 0;
        return;
      }
      const rawDt = (now - S.lastFrame) / 1000;
      const dt = clamp(Number.isFinite(rawDt) ? rawDt : 0.016, 0.001, 0.05);
      S.lastFrame = now;
      S.frameNo += 1;
      try {
        runCues(now);
        updateAnim(now, dt);
        render(now);
      } catch (err) {
        if (!S.errLogged) {
          S.errLogged = true;
          try {
            console.error('[quick-draw] render error:', err);
          } catch (_) {
            /* ignore */
          }
        }
      }
      if (!S.destroyed && S.visible) S.raf = requestAnimationFrame(frame);
      else S.raf = 0;
    }
    function startLoop() {
      if (S.destroyed || S.raf || !S.visible) return;
      S.lastFrame = perfNow();
      S.raf = requestAnimationFrame(frame);
    }
    function stopLoop() {
      if (S.raf) cancelAnimationFrame(S.raf);
      S.raf = 0;
    }
    function onVis() {
      if (S.destroyed) return;
      const hidden = !!(typeof document !== 'undefined' && document.hidden);
      if (hidden) {
        S.visible = false;
        stopLoop();
      } else {
        S.visible = true;
        S.lastFrame = perfNow();
        startLoop();
      }
    }

    /* =====================================================================
     * 11. 对外回调
     * ===================================================================== */
    // Season 2：开局自动请求 s2 模式（intro/ready 阶段，带有限重试；若服务器未切成功则退回经典玩法）。
    function requestS2() {
      if (S.destroyed || S.s2 || S.modeGaveUp) return;
      if (S.modeTries >= S2_MODE_MAX_TRIES) return;
      S.modeRequested = true;
      S.modeReqAt = perfNow();
      S.modeTries += 1;
      try {
        ctx.net?.sendInput?.({ type: 'mode', mode: 's2' });
      } catch (_) {
        /* ignore */
      }
      root.dataset.modeRequested = '1';
    }
    function applyS2Info(src) {
      if (!src || typeof src !== 'object') return;
      const first = !S.s2;
      S.s2 = true;
      S.modeGaveUp = false;
      if (Number.isFinite(src.winPoints)) S.winPoints = clamp(Math.round(src.winPoints), 1, 9);
      if (Number.isFinite(src.totalRounds)) S.totalRounds = clamp(Math.round(src.totalRounds), 1, 9);
      if (Number.isFinite(src.maxRounds)) S.maxRounds = clamp(Math.round(src.maxRounds), 1, 9);
      S.winsToWin = S.winPoints;
      if (Number.isFinite(src.focusMax)) S.focusMax = clamp(Math.round(src.focusMax), 1, 5);
      if (Number.isFinite(src.focusCost)) S.focusCost = clamp(Math.round(src.focusCost), 1, 5);
      if (Array.isArray(src.rules)) S.rules = src.rules.map((r) => ({ ...r }));
      if (src.rule && typeof src.rule === 'object' && typeof src.rule.key === 'string') {
        S.rule = {
          key: src.rule.key,
          name: typeof src.rule.name === 'string' ? src.rule.name : '',
          en: typeof src.rule.en === 'string' ? src.rule.en : '',
          points: Number.isFinite(src.rule.points) ? src.rule.points : 1,
          double: !!src.rule.double,
          silent: !!src.rule.silent,
        };
      }
      if (src.bounties && typeof src.bounties === 'object') {
        S.bounties = {
          p1: Array.isArray(src.bounties.p1) ? src.bounties.p1.slice() : [],
          p2: Array.isArray(src.bounties.p2) ? src.bounties.p2.slice() : [],
        };
      }
      if (Array.isArray(src.focus) && src.focus.length >= 2) {
        S.focus = [Math.max(0, src.focus[0] | 0), Math.max(0, src.focus[1] | 0)];
      }
      if (Array.isArray(src.steady) && src.steady.length >= 2) {
        S.steady = [!!src.steady[0], !!src.steady[1]];
      }
      if (first) {
        S.hudScores = [-1, -1];
        S.hudFocus = [-1, -1];
        S.hudSteady = [false, false];
        S.hudBounties = [-1, -1];
        S.focusPressAt = -1e9;
        root.classList.add('qd--s2');
        root.dataset.mode = 's2';
        updateHud();
      }
    }
    function onState(snap) {
      if (S.destroyed || !snap || typeof snap !== 'object') return;
      const now = perfNow();
      const round = Number.isFinite(snap.round) ? snap.round : S.round;
      const replay = Number.isFinite(snap.replay) ? snap.replay : S.replay;
      if (Array.isArray(snap.scores) && snap.scores.length >= 2) {
        S.scores = [
          Math.max(0, num(snap.scores[0], S.scores[0]) | 0),
          Math.max(0, num(snap.scores[1], S.scores[1]) | 0),
        ];
      }
      if (Number.isFinite(snap.winsToWin)) S.winsToWin = clamp(Math.round(snap.winsToWin), 1, 7);
      if (Number.isFinite(snap.maxRounds)) S.maxRounds = clamp(Math.round(snap.maxRounds), 1, 9);
      if (typeof snap.decider === 'boolean') S.decider = snap.decider;
      if (Number.isFinite(snap.phaseT)) S.phaseT = Math.max(0, snap.phaseT);
      S.snapAt = now;
      if (Number.isFinite(snap.phaseMs) && snap.phaseMs > 0) S.phaseDur = snap.phaseMs;
      const phase = typeof snap.phase === 'string' ? snap.phase : S.phase;
      if (snap.mode === 's2') applyS2Info(snap);
      if (!S.s2 && !S.modeRequested && (phase === 'intro' || phase === 'ready') && round === 1) {
        requestS2();
      }

      if (phase === 'over') {
        if (!S.over) {
          S.over = { winner: snap.winner === 0 || snap.winner === 1 ? snap.winner : null, stats: null };
        } else if (S.over.winner == null && (snap.winner === 0 || snap.winner === 1)) {
          S.over.winner = snap.winner;
        }
        if (S.phase !== 'over') {
          if (!S.overTriggered) enterOver(now);
          else {
            S.phase = 'over';
            S.key = 'over';
            S.phaseStart = now;
            updateHud();
          }
        }
        updateHud();
        return;
      }
      if (S.phase === 'over') return;

      if (snap.feint && typeof snap.feint === 'object' && phase === 'armed') {
        triggerFeint(snap.feint);
      }
      if (phase === 'result') {
        const last = snap.last && typeof snap.last === 'object' ? snap.last : null;
        if (last) {
          if (!Array.isArray(last.scores)) last.scores = S.scores.slice();
          enterResult(last, now, { phaseT: Number.isFinite(snap.phaseT) ? snap.phaseT : 0 });
        }
      } else if (phase === 'go') {
        if (Number.isFinite(snap.goAt)) S.goAt = snap.goAt;
        enterPhase('go', round, replay, now, { phaseT: S.phaseT, at: snap.goAt });
      } else if (phase === 'intro' || phase === 'ready' || phase === 'armed') {
        enterPhase(phase, round, replay, now, { phaseT: S.phaseT, phaseMs: S.phaseDur });
      }
      updateHud();
    }

    function onEvent(evt) {
      if (S.destroyed || !evt || typeof evt !== 'object') return;
      const now = perfNow();
      const type = typeof evt.type === 'string' ? evt.type : '';
      if (!type) return;
      const round = Number.isFinite(evt.round) ? evt.round : S.round;
      const replay = Number.isFinite(evt.replay) ? evt.replay : S.replay;
      if (type === 'round-intro') {
        enterPhase('intro', round, replay, now, { phaseMs: num(evt.introMs, 0) });
      } else if (type === 'round-ready') {
        enterPhase('ready', round, replay, now, { phaseMs: num(evt.readyMs, 0) });
      } else if (type === 'round-armed') {
        enterPhase('armed', round, replay, now, {});
      } else if (type === 'feint') {
        triggerFeint(evt);
      } else if (type === 'go') {
        if (Number.isFinite(evt.at)) S.goAt = evt.at;
        enterPhase('go', round, replay, now, { at: evt.at });
      } else if (type === 'round-result') {
        enterResult(evt, now, { phaseT: 0 });
      } else if (type === 'mode') {
        if (evt.mode === 's2') applyS2Info({ ...evt, rule: S.rule || undefined });
      } else if (type === 'focus') {
        if (S.s2 && (evt.slot === 0 || evt.slot === 1)) {
          const slot = evt.slot;
          if (Number.isFinite(evt.focus)) S.focus[slot] = Math.max(0, evt.focus | 0);
          if (evt.steady) S.steady[slot] = true;
          const localJust = slot === mySlot && now - S.focusPressAt < 800;
          if (!localJust) {
            sfx(slot === mySlot ? 'ui-ready' : 'ui-click', {
              gain: slot === mySlot ? 0.38 : 0.26,
              rate: 1.1,
              pan: panOf(slot),
            });
          }
          if (L) {
            const g = charGeom(slot);
            spawnFloatText('稳手就绪', g.head.x, g.head.y - L.charH * 0.24, [255, 214, 130], 0.55);
            spawnRing(g.chest.x, g.chest.y, Math.max(40, L.charH * 0.22), 0.3, [255, 214, 130], 0.65);
          }
          updateHud();
        }
      } else if (type === 'steady') {
        if (S.s2 && (evt.slot === 0 || evt.slot === 1)) {
          const slot = evt.slot;
          S.steady[slot] = false;
          if (Number.isFinite(evt.focus)) S.focus[slot] = Math.max(0, evt.focus | 0);
          const localShown = slot === mySlot && S.attempt.shieldLocalUsed;
          if (!localShown && L) {
            const g = charGeom(slot);
            spawnFloatText('稳手挡下!', g.head.x, g.head.y - L.charH * 0.24, [255, 214, 130], 0.7);
            spawnRing(g.chest.x, g.chest.y, Math.max(64, L.charH * 0.34), 0.4, [255, 214, 130], 0.9);
            spawnSparks(g.head.x, g.head.y - L.charH * 0.18, 10, [[255, 226, 170], [255, 244, 230]], 170);
            S.flash = { rgb: [255, 214, 130], alpha: 0.22, at: now, dur: 280 };
            addShake(4);
            sfx('whoosh', { gain: 0.4, rate: 0.85, pan: panOf(slot) });
            sfx('tick', { gain: 0.4, rate: 0.8, pan: panOf(slot) });
          }
          updateHud();
          announce(`${names[slot]} 的稳手挡下一次抢跑，回合继续！`);
        }
      }
      updateHud();
    }

    function onOver(result) {
      if (S.destroyed) return;
      const now = perfNow();
      const res = result && typeof result === 'object' ? result : {};
      const prev = S.over && typeof S.over === 'object' ? S.over : null;
      const winner = res.winner === 0 || res.winner === 1 ? res.winner : prev ? prev.winner : null;
      S.over = {
        winner: winner === 0 || winner === 1 ? winner : null,
        reason: typeof res.reason === 'string' ? res.reason : (prev && prev.reason) || 'first-to-3',
        stats: res.stats && typeof res.stats === 'object' ? res.stats : (prev && prev.stats) || null,
      };
      if (!S.overTriggered) {
        enterOver(now);
      } else {
        if (S.phase !== 'over') {
          S.phase = 'over';
          S.key = 'over';
        }
        if (S.over.winner === 0 || S.over.winner === 1) {
          S.pose = [S.over.winner === 1 ? 'lose' : 'win', S.over.winner === 0 ? 'lose' : 'win'];
        }
      }
      updateHud();
    }

    function destroy() {
      if (S.destroyed) return;
      S.destroyed = true;
      try {
        stopLoop();
      } catch (_) {
        /* ignore */
      }
      clearCues();
      S.parts.length = 0;
      S.feints.length = 0;
      try {
        root.removeEventListener('pointerdown', onPointerDown);
        root.removeEventListener('contextmenu', onContextMenu);
      } catch (_) {
        /* ignore */
      }
      try {
        window.removeEventListener('keydown', onKeyDown, false);
      } catch (_) {
        /* ignore */
      }
      try {
        document.removeEventListener('visibilitychange', onVis);
      } catch (_) {
        /* ignore */
      }
      try {
        if (ro) ro.disconnect();
      } catch (_) {
        /* ignore */
      }
      try {
        if (winResizeBound) window.removeEventListener('resize', resize);
      } catch (_) {
        /* ignore */
      }
      try {
        if (root.parentNode) root.parentNode.removeChild(root);
      } catch (_) {
        /* ignore */
      }
      try {
        if (cssLink && cssLink.parentNode) cssLink.parentNode.removeChild(cssLink);
      } catch (_) {
        /* ignore */
      }
      backdrop = null;
      noiseCanvas = null;
      noisePattern = null;
    }

    /* =====================================================================
     * 12. 初始化
     * ===================================================================== */
    let ro = null;
    let winResizeBound = false;
    buildNoise();
    resize();
    if (S.cam && !S.cam.initialized) {
      S.cam.initialized = true;
      S.cam.zoom = 1.02;
      S.cam.fx = S.w * 0.5;
      S.cam.fy = L.horizon - S.h * 0.06;
    }
    if (typeof ResizeObserver === 'function') {
      try {
        ro = new ResizeObserver(() => {
          if (!S.destroyed) resize();
        });
        ro.observe(root);
      } catch (_) {
        ro = null;
      }
    }
    if (!ro) {
      winResizeBound = true;
      window.addEventListener('resize', resize);
    }
    document.addEventListener('visibilitychange', onVis);
    S.visible = !(typeof document !== 'undefined' && document.hidden);
    startDuelMusic();
    updateHud();
    startLoop();

    return { onState, onEvent, onOver, destroy };
  },
};
