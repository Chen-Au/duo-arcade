// 深夜食堂 NIGHT KITCHEN · 客户端渲染器（双人合作料理）
// 只操作 ctx.stage 内部；所有判定/计时/得分以服务器快照与事件为准：
//   - 输入只发正常 game:input：{type:'act', orderId, action, opt?} / {type:'upgrade', id}。
//   - 画面：Canvas 绘制暖橙深夜食堂（雨夜窗、霓虹竖招牌、纸灯笼、吧台、汤锅蒸汽、火苗、招财团子猫店员、余烬/光尘），
//           DOM 小票订单卡 + HUD + 收工升级层 + 事件横幅；第二块 Canvas 画粒子/金币/彩带/飘字。
//   - 手机竖屏 390×844 采用两列小票 + 紧凑 HUD；触屏用 pointerdown 即点即发。
//   - prefers-reduced-motion：JS 关闭粒子/彩带/震屏/场景动效，CSS 关闭过渡与动画。
//   - 音频：优先使用新预设 chop/sizzle/serve/coin/upgrade 和 BGM kitchen；缺失时安全回退到现有预设与 hub。
//   - 测试钩子：window.__nightKitchen.getState() 只读（快照 + 本机 slot/角色），没有任何改分/跳过结算的能力。
import { audio } from '../audio.js';

const PLAYER_COLORS = ['#ff5c8a', '#3ee6ff'];
const ROLE_DEF = [
  {
    name: '砧板师傅',
    short: '砧板',
    fastTxt: '🔪 切配 · 🥘 装盘',
    fastNames: '切配 / 装盘',
  },
  {
    name: '掌勺师傅',
    short: '掌勺',
    fastTxt: '🔥 下锅/起锅 · 🍽 出餐',
    fastNames: '下锅/起锅 / 出餐',
  },
];
const STEP_LABEL = { chop: '切配', cook: '看火', plate: '装盘', season: '调味', duo: '合勺', serve: '出餐' };
const STEP_SHORT = { chop: '切', cook: '煮', plate: '装', season: '调', duo: '合', serve: '出' };
const STEP_ICON = { chop: '🔪', cook: '🍳', plate: '🥘', season: '🌶️', duo: '🤝', serve: '🍽️' };
const SEASON_ICONS = ['😋', '🌶️', '🚫'];
const SEASON_COLORS = ['#f2dfc8', '#ffd2c0', '#d4efd2'];
const NIGHT_NEON = [
  { main: '#ffb347', rgb: '255,170,80', hot: '#fff1d6' },
  { main: '#ff8db8', rgb: '255,132,184', hot: '#ffe2ef' },
  { main: '#ffd76b', rgb: '255,214,108', hot: '#fff6d8' },
];
const NIGHT_ICON = ['🌙', '🌃', '✨'];
const SERVE_CAP = 2;
const BURN_MARK = 1;

/* ============================== 小工具 ============================== */
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const num = (v, d = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const nowPerf = () => (typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now());

function escapeHtml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function pad2(n) {
  return n < 10 ? `0${n}` : String(n);
}

// 倒计时 mm:ss（向上取整，开局 01:30）
function fmtClock(ms) {
  const total = Math.max(0, Math.ceil(ms / 1000));
  return `${pad2(Math.floor(total / 60))}:${pad2(total % 60)}`;
}

function fmtPat(ms) {
  const total = Math.max(0, Math.ceil(ms / 1000));
  return `0:${pad2(total)}`;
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

function hexRgb(hex) {
  const h = String(hex || '').replace('#', '');
  if (h.length !== 6) return [255, 255, 255];
  const n = parseInt(h, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/* ============================== 插件 ============================== */
export default {
  id: 'night-kitchen',

  async create(ctx) {
    const stage = ctx && ctx.stage;
    if (!stage || typeof stage.appendChild !== 'function') {
      throw new Error('night-kitchen: ctx.stage is required');
    }
    const mySlot = ctx && ctx.mySlot === 1 ? 1 : 0;
    const otherSlot = 1 - mySlot;
    const rawPlayers = Array.isArray(ctx && ctx.players) ? ctx.players : [];
    const names = [0, 1].map((slot) => {
      const p = rawPlayers.find((x) => x && Number(x.slot) === slot);
      const n = p && typeof p.name === 'string' ? p.name.trim().slice(0, 12) : '';
      return n || (slot === 0 ? '玩家一' : '玩家二');
    });
    const au = (ctx && ctx.audio) || audio;
    const net = ctx && ctx.net && typeof ctx.net.sendInput === 'function' ? ctx.net : null;
    const roleMe = ROLE_DEF[mySlot];
    const roleOther = ROLE_DEF[otherSlot];
    const myColor = PLAYER_COLORS[mySlot];
    const otherColor = PLAYER_COLORS[otherSlot];

    let mq = null;
    try {
      mq = typeof window !== 'undefined' && window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
    } catch {
      mq = null;
    }

    /* ------------------------------ 状态 ------------------------------ */
    const S = {
      destroyed: false,
      raf: 0,
      lastFrame: 0,
      w: 0,
      h: 0,
      dpr: 1,
      hasState: false,
      snap: null,
      stateAt: 0,
      over: false,
      reduceMotion: !!(mq && mq.matches),
      cards: new Map(),
      particleSeq: 0,
      particles: [],
      flash: { a: 0, rgb: '255,170,80' },
      shake: 0,
      bannerUntil: 0,
      interSig: '',
      interOpen: false,
      prev: { combo: 0, rep: 0, revenue: 0, night: 0, phase: 'boot' },
      timers: [],
      myHud: null,
      musicChecked: false,
    };

    /* ------------------------------ DOM ------------------------------ */
    const root = document.createElement('div');
    root.className = 'nk';
    root.dataset.phase = 'boot';
    root.style.setProperty('--nk-me', myColor);
    root.style.setProperty('--nk-other', otherColor);
    root.style.setProperty('--nk-me-rgb', hexRgb(myColor).join(','));
    root.style.setProperty('--nk-other-rgb', hexRgb(otherColor).join(','));
    root.innerHTML = buildRootHtml();
    stage.appendChild(root);

    const $ = (sel) => root.querySelector(sel);
    const refs = {
      bg: $('.nk__bg'),
      fx: $('.nk__fx'),
      blackout: $('.nk__blackout'),
      blackoutLeft: $('.js-blackout-left'),
      nightNo: $('.js-night-no'),
      nightName: $('.js-night-name'),
      hearts: $('.js-hearts'),
      combo: $('.js-combo'),
      comboN: $('.js-combo-n'),
      comboMult: $('.js-combo-mult'),
      timerBox: $('.nk-hud__timer'),
      timer: $('.js-timer'),
      timerFill: $('.js-timer-fill'),
      revBox: $('.nk-hud__rev'),
      revNum: $('.js-rev-num'),
      goal: $('.js-goal'),
      revFill: $('.js-rev-fill'),
      total: $('.js-total'),
      lastcall: $('.js-lastcall'),
      banner: $('.nk-event'),
      bannerIco: $('.js-event-ico'),
      bannerTitle: $('.js-event-title'),
      bannerSub: $('.js-event-sub'),
      tickets: $('.nk-tickets'),
      foot: $('.nk-foot'),
      myRole: $('.js-my-role'),
      myFast: $('.js-my-fast'),
      otherRole: $('.js-other-role'),
      otherFast: $('.js-other-fast'),
      myRoleChip: $('.nk-role--me'),
      otherRoleChip: $('.nk-role--other'),
      flash: $('.nk__flash'),
      inter: $('.nk-inter'),
      interTitle: $('.js-inter-title'),
      interClock: $('.js-inter-clock'),
      interStats: $('.js-inter-stats'),
      interCards: $('.js-inter-cards'),
      interPicks: $('.js-inter-picks'),
      interHint: $('.js-inter-hint'),
      boot: $('.nk-boot'),
      stamp: $('.nk-stamp'),
      stampTitle: $('.js-stamp'),
      stampSub: $('.js-stamp-sub'),
    };
    const bg = refs.bg && refs.bg.getContext ? refs.bg.getContext('2d') : null;
    const fx = refs.fx && refs.fx.getContext ? refs.fx.getContext('2d') : null;

    refs.hearts.innerHTML = '<i>♥</i><i>♥</i><i>♥</i><i>♥</i><i>♥</i>';
    const heartEls = Array.from(refs.hearts.children);

    /* ------------------------------ 音频 ------------------------------ */
    function sfx(name, opts) {
      try {
        if (au && typeof au.sfx === 'function') return au.sfx(name, opts || {});
      } catch {
        /* 音频永远不能影响游戏 */
      }
      return false;
    }

    // 优先新预设；旧版 audio.js 还没上线时回退到现有预设（不报错、不静默）
    function sfx2(name, fallback, opts) {
      let ok = false;
      try {
        if (au && typeof au.sfx === 'function') ok = au.sfx(name, opts || {}) !== false;
      } catch {
        ok = false;
      }
      if (!ok && fallback) {
        try {
          if (au && typeof au.sfx === 'function') au.sfx(fallback, opts || {});
        } catch {
          /* ignore */
        }
      }
      return ok;
    }

    function ensureMusic() {
      try {
        if (au && typeof au.startMusic === 'function') au.startMusic('kitchen');
      } catch {
        /* ignore */
      }
      // 若 kitchen 曲目还没上线（audio.js 里没有该 track），startMusic 会安全 no-op；
      // 这里稍后确认，必要时把 BGM 接回 hub，避免整个游戏没有音乐。
      const timer = setTimeout(() => {
        if (S.destroyed || S.musicChecked) return;
        S.musicChecked = true;
        try {
          if (!au || typeof au.startMusic !== 'function') return;
          const cur = typeof au.currentTrack === 'string' ? au.currentTrack : '';
          if (cur !== 'kitchen') au.startMusic('hub');
        } catch {
          /* ignore */
        }
      }, 650);
      S.timers.push(timer);
    }
    ensureMusic();

    const jitter = (spread = 0.1) => 1 - spread / 2 + Math.random() * spread;
    const pan = mySlot === 0 ? -0.22 : 0.22;

    /* ------------------------------ DOM 小工具 ------------------------------ */
    function setText(el, txt) {
      if (!el) return;
      const v = String(txt);
      if (el._nkTxt === v) return;
      el._nkTxt = v;
      el.textContent = v;
    }

    function setW(el, pct) {
      if (!el) return;
      const v = clamp(pct, 0, 100);
      const key = Math.round(v * 10) / 10;
      if (el._nkW === key) return;
      el._nkW = key;
      el.style.width = `${key}%`;
    }

    function setLeft(el, pct) {
      if (!el) return;
      const v = clamp(pct, 0, 105);
      const key = Math.round(v * 10) / 10;
      if (el._nkL === key) return;
      el._nkL = key;
      el.style.left = `${key}%`;
    }

    function toggle(el, cls, on) {
      if (!el) return;
      const want = !!on;
      if (el.classList.contains(cls) === want) return;
      el.classList.toggle(cls, want);
    }

    function pulseClass(el, cls) {
      if (!el) return;
      el.classList.remove(cls);
      // 强制重排以重启动画（reduced-motion 下 CSS 会跳过动画）
      void el.offsetWidth;
      el.classList.add(cls);
    }

    function heartText(rep) {
      const on = clamp(Math.round(num(rep, 0)), 0, heartEls.length);
      for (let i = 0; i < heartEls.length; i += 1) heartEls[i].classList.toggle('is-on', i < on);
      if (refs.hearts) refs.hearts.setAttribute('aria-label', `口碑 ${on}/${heartEls.length}`);
    }

    /* ------------------------------ 事件横幅 ------------------------------ */
    function showBanner({ icon = '📢', title = '', sub = '', tone = 'info', ms = 2200 }) {
      const el = refs.banner;
      if (!el) return;
      el.hidden = false;
      el.dataset.tone = tone;
      el.classList.remove('is-in');
      if (refs.bannerIco) refs.bannerIco.textContent = icon;
      if (refs.bannerTitle) refs.bannerTitle.textContent = title;
      if (refs.bannerSub) refs.bannerSub.textContent = sub;
      void el.offsetWidth;
      el.classList.add('is-in');
      S.bannerUntil = nowPerf() + ms;
    }

    function hideBanner() {
      if (refs.banner && !refs.banner.hidden) refs.banner.hidden = true;
    }

    /* ------------------------------ 粒子 / 飘字 ------------------------------ */
    const COLORS = {
      gold: '#ffd76b',
      amber: '#ffb347',
      coral: '#ff7a5c',
      cream: '#fff1d6',
      cyan: '#7fe8ff',
      pink: '#ff8fb8',
      green: '#8df0b0',
      smoke: '#d9d2cd',
      red: '#ff5a4a',
      purple: '#c9a6ff',
    };

    function addP(p) {
      if (S.reduceMotion) return;
      if (S.particles.length > 280) S.particles.splice(0, S.particles.length - 240);
      S.particles.push(p);
    }

    function floater(text, x, y, o = {}) {
      if (S.reduceMotion) return;
      addP({
        kind: 'text',
        x,
        y,
        vx: num(o.vx, 0),
        vy: num(o.vy, -42),
        g: 0,
        drag: 0.985,
        life: 0,
        maxLife: num(o.life, 1.15),
        delay: num(o.delay, 0),
        size: num(o.size, 22),
        color: o.color || COLORS.gold,
        text: String(text),
        weight: o.weight || 900,
        stroke: o.stroke || 'rgba(30,12,8,.85)',
      });
    }

    function sparks(x, y, n, colors, speed = 170, size = 3, up = -60) {
      if (S.reduceMotion) return;
      for (let i = 0; i < n; i += 1) {
        const a = Math.random() * Math.PI * 2;
        const v = speed * (0.35 + Math.random() * 0.85);
        addP({
          kind: Math.random() < 0.4 ? 'star' : 'spark',
          x: x + (Math.random() - 0.5) * 10,
          y: y + (Math.random() - 0.5) * 10,
          vx: Math.cos(a) * v,
          vy: Math.sin(a) * v * 0.8 + up,
          g: 320,
          drag: 0.985,
          life: 0,
          maxLife: 0.45 + Math.random() * 0.45,
          size: size * (0.6 + Math.random() * 0.9),
          color: colors[Math.floor(Math.random() * colors.length)],
          rot: Math.random() * 6.28,
          vr: (Math.random() - 0.5) * 9,
        });
      }
    }

    function coins(x, y, n) {
      if (S.reduceMotion) return;
      for (let i = 0; i < n; i += 1) {
        addP({
          kind: 'coin',
          x: x + (Math.random() - 0.5) * 34,
          y: y + (Math.random() - 0.5) * 10,
          vx: (Math.random() - 0.5) * 220,
          vy: -180 - Math.random() * 170,
          g: 620,
          drag: 0.992,
          life: 0,
          maxLife: 0.8 + Math.random() * 0.35,
          size: 9 + Math.random() * 5,
          color: Math.random() < 0.35 ? '#fff0a8' : COLORS.gold,
          rot: Math.random() * 6.28,
          vr: (Math.random() - 0.5) * 8,
        });
      }
    }

    function confetti(n = 70) {
      if (S.reduceMotion) return;
      const palette = [COLORS.gold, COLORS.amber, COLORS.coral, COLORS.cream, COLORS.cyan, COLORS.pink, COLORS.green, COLORS.purple];
      for (let i = 0; i < n; i += 1) {
        addP({
          kind: 'confetti',
          x: Math.random() * S.w,
          y: -12 - Math.random() * S.h * 0.25,
          vx: (Math.random() - 0.5) * 130,
          vy: 150 + Math.random() * 210,
          g: 90,
          drag: 0.995,
          life: 0,
          maxLife: 2.4 + Math.random() * 1.6,
          size: 6 + Math.random() * 7,
          color: palette[Math.floor(Math.random() * palette.length)],
          rot: Math.random() * 6.28,
          vr: (Math.random() - 0.5) * 10,
        });
      }
    }

    function smoke(x, y, n = 6) {
      if (S.reduceMotion) return;
      for (let i = 0; i < n; i += 1) {
        addP({
          kind: 'puff',
          x: x + (Math.random() - 0.5) * 30,
          y: y + (Math.random() - 0.5) * 16,
          vx: (Math.random() - 0.5) * 34,
          vy: -34 - Math.random() * 48,
          g: -8,
          drag: 0.99,
          life: 0,
          maxLife: 0.8 + Math.random() * 0.6,
          size: 12 + Math.random() * 16,
          color: i % 3 === 0 ? '#4b3b3b' : COLORS.smoke,
        });
      }
    }

    function flash(rgb, a) {
      S.flash.rgb = rgb;
      S.flash.a = Math.max(S.flash.a, a);
    }

    function shake(mag) {
      if (S.reduceMotion) return;
      S.shake = Math.max(S.shake, mag);
    }

    function orderAnchor(orderId) {
      const rec = S.cards.get(orderId);
      if (rec && rec.el && rec.el.isConnected) {
        const r = rec.el.getBoundingClientRect();
        const rr = root.getBoundingClientRect();
        if (r.width > 0) {
          return { x: clamp(r.left - rr.left + r.width / 2, 40, S.w - 40), y: clamp(r.top - rr.top + 26, 70, S.h - 80) };
        }
      }
      return { x: S.w * 0.5, y: S.h * 0.4 };
    }

    /* =====================================================================
     * 场景（背景 Canvas）
     * ===================================================================== */
    function drawScene(t) {
      if (!bg || S.w <= 0 || S.h <= 0) return;
      const W = S.w;
      const H = S.h;
      const reduce = S.reduceMotion;
      const nightIdx = clamp(Math.round(num(S.snap && S.snap.night, 1)) - 1, 0, 2);
      const neon = NIGHT_NEON[nightIdx];
      const horizon = Math.round(H * 0.72);
      const g = bg;
      g.clearRect(0, 0, W, H);

      // 底色：深夜紫 → 暖橙
      let grd = g.createLinearGradient(0, 0, 0, H);
      grd.addColorStop(0, '#090817');
      grd.addColorStop(0.34, '#1b1028');
      grd.addColorStop(0.62, '#341722');
      grd.addColorStop(0.74, '#431d1c');
      grd.addColorStop(1, '#160a09');
      g.fillStyle = grd;
      g.fillRect(0, 0, W, H);

      // 后墙瓷砖
      g.save();
      g.strokeStyle = 'rgba(255,214,170,0.045)';
      g.lineWidth = 1;
      for (let x = 0; x < W; x += 58) {
        g.beginPath();
        g.moveTo(x + 0.5, 0);
        g.lineTo(x + 0.5, horizon);
        g.stroke();
      }
      for (let y = horizon - 6; y > -80; y -= 58) {
        g.beginPath();
        g.moveTo(0, y + 0.5);
        g.lineTo(W, y + 0.5);
        g.stroke();
      }
      g.restore();

      // 暖光（吧台中心）
      const glow = g.createRadialGradient(W * 0.5, horizon - 30, 8, W * 0.5, horizon - 30, Math.max(W, H) * 0.62);
      glow.addColorStop(0, 'rgba(255,150,70,0.34)');
      glow.addColorStop(0.45, 'rgba(255,112,60,0.13)');
      glow.addColorStop(1, 'rgba(255,90,50,0)');
      g.fillStyle = glow;
      g.fillRect(0, 0, W, H);

      // 雨夜窗
      const winW = clamp(W * 0.2, 118, 212);
      const winH = clamp(H * 0.26, 104, 178);
      const winX = Math.max(16, W * 0.055);
      const winY = Math.max(104, H * 0.235);
      g.save();
      roundRect(g, winX, winY, winW, winH, 10);
      g.fillStyle = '#24120e';
      g.fill();
      roundRect(g, winX + 7, winY + 7, winW - 14, winH - 14, 6);
      g.fillStyle = '#0a122c';
      g.fill();
      g.save();
      roundRect(g, winX + 7, winY + 7, winW - 14, winH - 14, 6);
      g.clip();
      const sky = g.createLinearGradient(0, winY, 0, winY + winH);
      sky.addColorStop(0, '#0a1030');
      sky.addColorStop(0.6, '#1d2248');
      sky.addColorStop(1, '#3a2440');
      g.fillStyle = sky;
      g.fillRect(winX + 7, winY + 7, winW - 14, winH - 14);
      // 月亮
      g.fillStyle = 'rgba(255,240,200,0.86)';
      g.beginPath();
      g.arc(winX + winW * 0.74, winY + winH * 0.28, clamp(winW * 0.075, 8, 15), 0, Math.PI * 2);
      g.fill();
      g.fillStyle = 'rgba(255,230,170,0.1)';
      g.beginPath();
      g.arc(winX + winW * 0.74, winY + winH * 0.28, clamp(winW * 0.15, 16, 30), 0, Math.PI * 2);
      g.fill();
      // 霓虹光斑
      const bokeh = [
        { x: 0.24, y: 0.62, r: 0.09, c: '255,122,180' },
        { x: 0.42, y: 0.76, r: 0.12, c: '80,220,255' },
        { x: 0.64, y: 0.58, r: 0.08, c: '255,190,90' },
        { x: 0.86, y: 0.72, r: 0.11, c: '255,110,90' },
      ];
      for (const b of bokeh) {
        const bx = winX + winW * b.x;
        const by = winY + winH * b.y;
        const br = Math.max(8, winW * b.r);
        const rg = g.createRadialGradient(bx, by, 1, bx, by, br);
        rg.addColorStop(0, `rgba(${b.c},0.75)`);
        rg.addColorStop(0.5, `rgba(${b.c},0.28)`);
        rg.addColorStop(1, `rgba(${b.c},0)`);
        g.fillStyle = rg;
        g.beginPath();
        g.arc(bx, by, br, 0, Math.PI * 2);
        g.fill();
      }
      // 远处楼房剪影 + 灯窗
      g.fillStyle = 'rgba(8,8,22,0.82)';
      const baseY = winY + winH - 7;
      const buildings = [
        [0.02, 0.34, 0.42],
        [0.2, 0.2, 0.55],
        [0.36, 0.24, 0.38],
        [0.58, 0.16, 0.5],
        [0.72, 0.28, 0.34],
        [0.86, 0.18, 0.46],
      ];
      for (const [fx0, fw, fh] of buildings) {
        const bw = (winW - 14) * fw;
        const bh = winH * fh;
        g.fillRect(winX + 7 + (winW - 14) * fx0, baseY - bh, bw, bh);
      }
      // 灯窗（少量）
      for (let i = 0; i < 14; i += 1) {
        const lx = winX + 14 + ((i * 37) % Math.max(1, winW - 34));
        const ly = baseY - 12 - ((i * 23) % Math.max(1, Math.round(winH * 0.42)));
        g.fillStyle = i % 3 === 0 ? 'rgba(255,214,130,0.7)' : i % 3 === 1 ? 'rgba(120,220,255,0.5)' : 'rgba(255,140,170,0.5)';
        g.fillRect(lx, ly, 3, 4);
      }
      // 雨丝
      const rainN = reduce ? 10 : 22;
      g.strokeStyle = 'rgba(178,220,255,0.28)';
      g.lineWidth = 1;
      for (let i = 0; i < rainN; i += 1) {
        const rx = winX + 9 + ((i * 31 + (reduce ? 0 : (t * 0.045) % 40)) % (winW - 18));
        const ry = winY + 9 + ((i * 47 + (reduce ? 0 : (t * 0.26) % 90)) % (winH - 26));
        g.beginPath();
        g.moveTo(rx, ry);
        g.lineTo(rx - 3, ry + 11);
        g.stroke();
      }
      // 玻璃反光
      g.fillStyle = 'rgba(255,255,255,0.045)';
      g.beginPath();
      g.moveTo(winX + winW * 0.12, winY + 7);
      g.lineTo(winX + winW * 0.34, winY + 7);
      g.lineTo(winX + winW * 0.08, winY + winH - 7);
      g.lineTo(winX - winW * 0.05, winY + winH - 7);
      g.closePath();
      g.fill();
      g.restore();
      // 窗框十字
      g.strokeStyle = '#2c1710';
      g.lineWidth = 5;
      g.beginPath();
      g.moveTo(winX + winW * 0.52, winY + 7);
      g.lineTo(winX + winW * 0.52, winY + winH - 7);
      g.moveTo(winX + 7, winY + winH * 0.5);
      g.lineTo(winX + winW - 7, winY + winH * 0.5);
      g.stroke();
      g.restore();

      // 窗边斜落的冷光（夜街的反光）
      g.save();
      g.globalCompositeOperation = 'screen';
      const beam = g.createLinearGradient(winX + winW, winY, winX + winW + W * 0.4, winY + winH + H * 0.25);
      beam.addColorStop(0, 'rgba(140,170,255,0.055)');
      beam.addColorStop(1, 'rgba(140,170,255,0)');
      g.fillStyle = beam;
      g.beginPath();
      g.moveTo(winX + winW - 8, winY + 10);
      g.lineTo(winX + winW + W * 0.22, winY + winH * 0.2);
      g.lineTo(winX + winW + W * 0.36, winY + winH * 1.15);
      g.lineTo(winX + winW - 8, winY + winH - 8);
      g.closePath();
      g.fill();
      g.restore();

      // 霓虹竖招牌
      const chars = ['深', '夜', '食', '堂'];
      const signSize = clamp(W * 0.034, 21, 34);
      const signX = W - Math.max(30, W * 0.055);
      const signY = Math.max(100, H * 0.2);
      const lineH = signSize * 1.34;
      const boardW = signSize * 1.62;
      const boardH = lineH * chars.length + 16;
      g.save();
      roundRect(g, signX - boardW / 2, signY - 8, boardW, boardH, 8);
      g.fillStyle = 'rgba(14,6,14,0.85)';
      g.fill();
      g.lineWidth = 2;
      g.strokeStyle = `rgba(${neon.rgb},0.8)`;
      g.shadowColor = neon.main;
      g.shadowBlur = 14;
      g.stroke();
      g.shadowBlur = 0;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.font = `900 ${signSize}px "Microsoft YaHei UI","Microsoft YaHei","PingFang SC","Noto Sans SC",sans-serif`;
      for (let i = 0; i < chars.length; i += 1) {
        const cy = signY + 8 + lineH * i + lineH / 2;
        const flick = reduce ? 1 : 0.86 + 0.14 * Math.sin(t * 0.004 + i * 1.7);
        g.shadowColor = neon.main;
        g.shadowBlur = 18;
        g.fillStyle = `rgba(${neon.rgb},${0.86 * flick})`;
        g.fillText(chars[i], signX, cy);
        g.shadowBlur = 5;
        g.fillStyle = neon.hot;
        g.fillText(chars[i], signX, cy);
      }
      g.shadowBlur = 0;
      g.font = `800 ${Math.max(8, signSize * 0.3)}px "Bahnschrift","Arial Narrow",sans-serif`;
      g.fillStyle = `rgba(${neon.rgb},0.82)`;
      g.fillText('N I G H T', signX, signY + boardH + 10);
      g.fillText('K I T C H E N', signX, signY + boardH + 10 + Math.max(10, signSize * 0.42));
      g.restore();

      // 置物架 + 酒瓶（不抢小票，只做暖色层次）
      const shelfY = horizon - clamp(H * 0.12, 54, 96);
      drawWallDecor(g, W, H, horizon, shelfY, t, reduce);
      const shelfX = Math.max(winX + winW + 24, W * 0.33);
      const shelfW = Math.max(60, W - Math.max(46, W * 0.08) - shelfX);
      if (shelfW > 80) {
        g.save();
        g.fillStyle = 'rgba(60,32,20,0.92)';
        g.fillRect(shelfX, shelfY, shelfW, 6);
        g.fillStyle = 'rgba(255,170,100,0.22)';
        g.fillRect(shelfX, shelfY, shelfW, 1.5);
        const step = clamp(shelfW / 9, 24, 42);
        const bottleColors = ['rgba(230,160,70,0.6)', 'rgba(110,190,150,0.55)', 'rgba(230,100,110,0.55)', 'rgba(140,170,240,0.5)'];
        for (let x = shelfX + step * 0.6, i = 0; x < shelfX + shelfW - 8; x += step, i += 1) {
          const bh = clamp(H * 0.045, 18, 32) + (i % 3) * 5;
          const bw = clamp(step * 0.32, 8, 13);
          g.fillStyle = bottleColors[i % bottleColors.length];
          roundRect(g, x, shelfY - bh, bw, bh, 3);
          g.fill();
          g.fillRect(x + bw * 0.32, shelfY - bh - 5, bw * 0.36, 6);
          g.fillStyle = 'rgba(0,0,0,0.22)';
          g.fillRect(x + bw * 0.12, shelfY - bh * 0.55, bw * 0.76, bh * 0.2);
          g.fillStyle = 'rgba(255,255,255,0.18)';
          g.fillRect(x + 1.5, shelfY - bh + 3, 2, bh - 7);
        }
        g.restore();
      }

      // 吊灯笼
      const lanterns = [
        { fx: 0.075, ch: '酒' },
        { fx: 0.185, ch: '面' },
        { fx: 0.83, ch: '夜' },
        { fx: 0.93, ch: '食' },
      ];
      for (let i = 0; i < lanterns.length; i += 1) {
        const L = lanterns[i];
        const sway = reduce ? 0 : Math.sin(t * 0.0009 + i * 1.2) * 3.2;
        const lx = W * L.fx + sway;
        const ly = Math.max(96, H * 0.145) + (i % 2) * 16;
        const lw = clamp(W * 0.04, 24, 40);
        const lh = lw * 1.28;
        g.save();
        g.strokeStyle = 'rgba(30,16,12,0.9)';
        g.lineWidth = 2;
        g.beginPath();
        g.moveTo(W * L.fx, 0);
        g.lineTo(lx, ly);
        g.stroke();
        const halo = g.createRadialGradient(lx, ly + lh * 0.5, 2, lx, ly + lh * 0.5, lw * 2.4);
        halo.addColorStop(0, 'rgba(255,150,70,0.36)');
        halo.addColorStop(1, 'rgba(255,150,70,0)');
        g.fillStyle = halo;
        g.beginPath();
        g.arc(lx, ly + lh * 0.5, lw * 2.4, 0, Math.PI * 2);
        g.fill();
        const lg = g.createLinearGradient(lx - lw / 2, 0, lx + lw / 2, 0);
        lg.addColorStop(0, '#c9431f');
        lg.addColorStop(0.45, '#ff8a3a');
        lg.addColorStop(0.7, '#ffb85c');
        lg.addColorStop(1, '#a83418');
        g.fillStyle = lg;
        g.beginPath();
        g.ellipse(lx, ly + lh * 0.52, lw * 0.52, lh * 0.52, 0, 0, Math.PI * 2);
        g.fill();
        g.strokeStyle = 'rgba(80,22,10,0.65)';
        g.lineWidth = 1;
        for (let k = -1; k <= 1; k += 1) {
          g.beginPath();
          g.ellipse(lx, ly + lh * 0.52, lw * 0.52 * (0.42 + 0.26 * Math.abs(k)), lh * 0.52, 0, 0, Math.PI * 2);
          g.stroke();
        }
        g.fillStyle = '#20100c';
        g.fillRect(lx - lw * 0.28, ly - 1, lw * 0.56, lh * 0.1 + 2);
        g.fillRect(lx - lw * 0.28, ly + lh * 0.98, lw * 0.56, lh * 0.1 + 2);
        g.fillStyle = 'rgba(46,18,8,0.85)';
        g.font = `900 ${Math.max(11, lw * 0.46)}px "Microsoft YaHei UI","Microsoft YaHei","PingFang SC",sans-serif`;
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        g.fillText(L.ch, lx, ly + lh * 0.53);
        g.strokeStyle = '#ffd58a';
        g.lineWidth = 1.4;
        g.beginPath();
        g.moveTo(lx, ly + lh * 1.06);
        g.lineTo(lx, ly + lh * 1.36);
        g.stroke();
        g.restore();
      }

      // 吧台
      g.save();
      let counter = g.createLinearGradient(0, horizon, 0, H);
      counter.addColorStop(0, '#3c1d13');
      counter.addColorStop(0.25, '#28120e');
      counter.addColorStop(1, '#100706');
      g.fillStyle = counter;
      g.fillRect(0, horizon, W, H - horizon);
      g.fillStyle = 'rgba(255,176,104,0.26)';
      g.fillRect(0, horizon, W, 2.5);
      g.fillStyle = 'rgba(255,210,150,0.07)';
      g.fillRect(0, horizon + 2.5, W, 9);
      g.strokeStyle = 'rgba(0,0,0,0.2)';
      g.lineWidth = 1;
      for (let x = 0; x < W; x += Math.max(54, W / 11)) {
        g.beginPath();
        g.moveTo(x + 0.5, horizon + 12);
        g.lineTo(x + 0.5, H);
        g.stroke();
      }
      g.fillStyle = 'rgba(255,150,80,0.06)';
      g.fillRect(0, horizon + 18, W, 1);
      g.restore();

      // 吧台正面挂着的暖帘（深夜食堂）
      drawNoren(g, W, H, horizon, t, reduce);

      const potW = clamp(W * 0.125, 86, 150);
      const potH = potW * 0.56;
      const potCx = W * 0.22;
      const potBase = horizon - 2;
      const potTop = potBase - potH;

      // 灶台火（汤锅）
      drawFlames(g, potCx, horizon + 2, potW * 0.74, potH * 0.66, t, reduce);
      // 汤锅
      g.save();
      let pot = g.createLinearGradient(potCx - potW / 2, 0, potCx + potW / 2, 0);
      pot.addColorStop(0, '#17141b');
      pot.addColorStop(0.3, '#3a3540');
      pot.addColorStop(0.55, '#221d26');
      pot.addColorStop(1, '#100d13');
      g.fillStyle = pot;
      roundRect(g, potCx - potW / 2, potTop, potW, potH, potW * 0.16);
      g.fill();
      g.fillStyle = 'rgba(255,160,90,0.2)';
      roundRect(g, potCx - potW / 2, potTop + potH * 0.72, potW, potH * 0.1, 4);
      g.fill();
      // 锅沿
      g.fillStyle = '#4a3f46';
      g.beginPath();
      g.ellipse(potCx, potTop, potW / 2, potW * 0.09, 0, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = '#ff9b42';
      g.beginPath();
      g.ellipse(potCx, potTop + 1, potW * 0.4, potW * 0.062, 0, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = 'rgba(255,238,170,0.75)';
      g.beginPath();
      g.ellipse(potCx - potW * 0.06, potTop, potW * 0.14, potW * 0.026, 0, 0, Math.PI * 2);
      g.fill();
      // 锅盖（斜靠）
      g.save();
      g.translate(potCx + potW * 0.5, potTop - potH * 0.06);
      g.rotate(-0.95);
      g.fillStyle = '#2c2329';
      g.beginPath();
      g.ellipse(0, 0, potW * 0.4, potW * 0.075, 0, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = '#6a5a55';
      g.beginPath();
      g.arc(0, -5, 6, 0, Math.PI * 2);
      g.fill();
      g.restore();
      g.restore();

      // 蒸汽
      const steamN = reduce ? 4 : 7;
      for (let i = 0; i < steamN; i += 1) {
        const phase = reduce ? i / steamN : ((t * 0.00016 + i / steamN) % 1 + 1) % 1;
        const sx = potCx + Math.sin(phase * 6.2 + i * 1.9) * potW * 0.3;
        const sy = potTop - 6 - phase * Math.min(190, H * 0.24);
        const sr = 8 + phase * 26;
        g.fillStyle = `rgba(255,244,230,${(1 - phase) * 0.16})`;
        g.beginPath();
        g.arc(sx, sy, sr, 0, Math.PI * 2);
        g.fill();
      }

      // 平底锅 + 火苗（炉眼 2）
      const panCx = W * 0.54;
      const panW = clamp(W * 0.1, 66, 118);
      const panY = horizon - 10;
      drawFlames(g, panCx, horizon + 2, panW * 0.68, panW * 0.36, t + 800, reduce);
      g.save();
      g.fillStyle = '#1c171c';
      g.beginPath();
      g.ellipse(panCx, panY, panW / 2, panW * 0.17, 0, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = '#3a3037';
      g.beginPath();
      g.ellipse(panCx, panY - 2, panW / 2, panW * 0.15, 0, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = 'rgba(255,170,80,0.45)';
      g.beginPath();
      g.ellipse(panCx, panY - 2, panW * 0.36, panW * 0.1, 0, 0, Math.PI * 2);
      g.fill();
      // 锅里的食材色块
      const bits = ['#ffd166', '#ff9a5c', '#8fe3a0', '#ffe9c0'];
      for (let i = 0; i < 4; i += 1) {
        g.fillStyle = bits[i];
        g.beginPath();
        g.arc(panCx - panW * 0.2 + i * panW * 0.13, panY - 4 - (i % 2) * 2, panW * 0.035, 0, Math.PI * 2);
        g.fill();
      }
      // 锅柄
      g.strokeStyle = '#2a1c18';
      g.lineWidth = Math.max(4, panW * 0.07);
      g.lineCap = 'round';
      g.beginPath();
      g.moveTo(panCx + panW * 0.42, panY - 2);
      g.lineTo(panCx + panW * 0.85, panY - panW * 0.2);
      g.stroke();
      g.restore();

      // 碗碟堆
      const bowlX = W * 0.71;
      g.save();
      for (let i = 0; i < 3; i += 1) {
        const by = horizon - 4 - i * 9;
        g.fillStyle = i % 2 ? '#f1e2ca' : '#e4cfb0';
        g.beginPath();
        g.ellipse(bowlX, by, 21 - i * 3, 5.5, 0, 0, Math.PI * 2);
        g.fill();
        g.fillStyle = 'rgba(60,20,10,0.25)';
        g.fillRect(bowlX - 19 + i * 3, by + 2, 38 - i * 6, 2);
      }
      g.fillStyle = '#c6462c';
      g.globalAlpha = 0.85;
      g.beginPath();
      g.ellipse(bowlX + 2, horizon - 35, 14, 4.5, -0.12, 0, Math.PI * 2);
      g.fill();
      g.restore();

      // 团子猫店员（招财猫彩蛋）
      drawMascot(g, W * 0.865, horizon - 2, clamp(W * 0.086, 50, 92), t, reduce);

      // 光尘 / 余烬
      if (!reduce) {
        for (let i = 0; i < 14; i += 1) {
          const px = ((i * 173.3 + t * (0.006 + (i % 4) * 0.004)) % (W + 40)) - 20;
          const py = horizon - 60 - ((i * 71.7 + t * (0.012 + (i % 3) * 0.008)) % Math.max(120, H * 0.42));
          const pa = 0.18 + 0.22 * Math.sin(t * 0.0017 + i);
          g.fillStyle = `rgba(255,196,120,${Math.max(0, pa)})`;
          g.beginPath();
          g.arc(px, py, 1.1 + (i % 3) * 0.5, 0, Math.PI * 2);
          g.fill();
        }
      }

      // 底部压暗（给页脚/粒子留层次）
      const bottom = g.createLinearGradient(0, H - 120, 0, H);
      bottom.addColorStop(0, 'rgba(8,4,8,0)');
      bottom.addColorStop(1, 'rgba(8,4,8,0.62)');
      g.fillStyle = bottom;
      g.fillRect(0, H - 120, W, 120);

      // 暗角
      const vg = g.createRadialGradient(W * 0.5, H * 0.48, Math.min(W, H) * 0.28, W * 0.5, H * 0.5, Math.max(W, H) * 0.78);
      vg.addColorStop(0, 'rgba(0,0,0,0)');
      vg.addColorStop(1, 'rgba(0,0,0,0.5)');
      g.fillStyle = vg;
      g.fillRect(0, 0, W, H);
    }

    function drawWallDecor(g, W, H, horizon, shelfY, t, reduce) {
      // 圆形挂钟（指针随真实时间慢慢走；减少动态时静止）
      const cxk = W * 0.37;
      const cyk = Math.max(150, shelfY - clamp(H * 0.14, 64, 110));
      const rk = clamp(W * 0.03, 22, 34);
      if (cyk - rk > 100 && cxk > 100 && cyk < horizon - 20) {
        g.save();
        g.fillStyle = '#2a1510';
        g.beginPath();
        g.arc(cxk, cyk, rk + 4, 0, Math.PI * 2);
        g.fill();
        g.fillStyle = '#f4e3c6';
        g.beginPath();
        g.arc(cxk, cyk, rk, 0, Math.PI * 2);
        g.fill();
        g.strokeStyle = 'rgba(90,45,20,0.5)';
        g.lineWidth = 2;
        g.beginPath();
        g.arc(cxk, cyk, rk - 3, 0, Math.PI * 2);
        g.stroke();
        for (let i = 0; i < 12; i += 1) {
          const a = (i / 12) * Math.PI * 2;
          g.fillStyle = i % 3 === 0 ? '#a4432a' : 'rgba(70,36,20,0.5)';
          g.beginPath();
          g.arc(cxk + Math.cos(a) * (rk - 7), cyk + Math.sin(a) * (rk - 7), i % 3 === 0 ? 1.8 : 1.1, 0, Math.PI * 2);
          g.fill();
        }
        const sec = reduce ? 0 : (t * 0.00008) % (Math.PI * 2);
        const minute = reduce ? -0.9 : (t * 0.000013) % (Math.PI * 2) - 1.3;
        g.strokeStyle = '#3a1f14';
        g.lineCap = 'round';
        g.lineWidth = 3;
        g.beginPath();
        g.moveTo(cxk, cyk);
        g.lineTo(cxk + Math.cos(minute) * rk * 0.48, cyk + Math.sin(minute) * rk * 0.48);
        g.stroke();
        g.lineWidth = 2;
        g.beginPath();
        g.moveTo(cxk, cyk);
        g.lineTo(cxk + Math.cos(sec) * rk * 0.7, cyk + Math.sin(sec) * rk * 0.7);
        g.stroke();
        g.fillStyle = '#8a3a22';
        g.beginPath();
        g.arc(cxk, cyk, 2.6, 0, Math.PI * 2);
        g.fill();
        g.restore();
      }
      // 手写菜单木牌
      const bw = clamp(W * 0.105, 104, 150);
      const bh = clamp(H * 0.13, 72, 100);
      const bx = W * 0.7 - bw / 2;
      const by = Math.max(150, shelfY - bh - clamp(H * 0.06, 24, 44));
      if (bx > cxk + rk + 30 && by > 100 && bx + bw < W - 110) {
        g.save();
        g.fillStyle = '#2d1710';
        roundRect(g, bx - 4, by - 4, bw + 8, bh + 8, 8);
        g.fill();
        g.fillStyle = '#f2dfc0';
        roundRect(g, bx, by, bw, bh, 5);
        g.fill();
        g.strokeStyle = 'rgba(120,64,28,0.4)';
        g.lineWidth = 1.5;
        roundRect(g, bx + 4, by + 4, bw - 8, bh - 8, 3);
        g.stroke();
        g.fillStyle = '#7a2f1c';
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        g.font = `900 ${clamp(bw * 0.14, 12, 16)}px "Microsoft YaHei UI","Microsoft YaHei","PingFang SC",sans-serif`;
        g.fillText('今 日 菜 单', bx + bw / 2, by + bh * 0.24);
        g.fillStyle = 'rgba(58,32,18,0.78)';
        g.font = `700 ${clamp(bw * 0.105, 9, 12)}px "Microsoft YaHei UI","Microsoft YaHei","PingFang SC",sans-serif`;
        const lines = ['拉面 · 煎饺 · 蛋包饭', '炒饭 · 味噌汤', '关东煮 · 星夜限定'];
        lines.forEach((line, i) => g.fillText(line, bx + bw / 2, by + bh * (0.45 + i * 0.19)));
        g.restore();
      }
    }

    function drawNoren(g, W, H, horizon, t, reduce) {
      const bw = clamp(W * 0.42, 236, 560);
      const bh = clamp(H * 0.105, 42, 68);
      const x0 = W * 0.5 - bw / 2;
      const y0 = horizon + Math.max(16, H * 0.022);
      const chars = ['深', '夜', '食', '堂'];
      const n = chars.length;
      const gap = Math.max(3, bw * 0.012);
      const pw = (bw - gap * (n - 1)) / n;
      g.save();
      g.fillStyle = '#2a140e';
      roundRect(g, x0 - 10, y0 - 6, bw + 20, 6, 3);
      g.fill();
      g.fillStyle = 'rgba(255,190,120,0.35)';
      g.fillRect(x0 - 6, y0 - 5, bw + 12, 1.2);
      for (let i = 0; i < n; i += 1) {
        const sway = reduce ? 0 : Math.sin(t * 0.0011 + i * 0.8) * 2.2;
        const px = x0 + i * (pw + gap) + sway;
        const grad = g.createLinearGradient(0, y0, 0, y0 + bh);
        grad.addColorStop(0, i % 2 === 0 ? '#2a2554' : '#252048');
        grad.addColorStop(0.75, i % 2 === 0 ? '#1c183c' : '#191636');
        grad.addColorStop(1, '#12102a');
        g.fillStyle = grad;
        g.beginPath();
        g.moveTo(px, y0);
        g.lineTo(px + pw, y0);
        g.lineTo(px + pw, y0 + bh);
        g.quadraticCurveTo(px + pw * 0.5, y0 + bh + (reduce ? 3 : 5 + Math.sin(t * 0.0016 + i) * 2), px, y0 + bh);
        g.closePath();
        g.fill();
        g.fillStyle = 'rgba(0,0,0,0.22)';
        g.fillRect(px + pw - 2, y0 + 2, 2, bh - 4);
        g.fillStyle = 'rgba(255,200,140,0.07)';
        g.fillRect(px + 1, y0 + 1.5, 1.2, bh - 5);
        g.fillStyle = 'rgba(255,170,90,0.22)';
        g.fillRect(px, y0, pw, 2);
        const fs = Math.min(bh * 0.56, pw * 0.7);
        g.font = `900 ${fs}px "Microsoft YaHei UI","Microsoft YaHei","PingFang SC",sans-serif`;
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        g.fillStyle = 'rgba(255,226,186,0.9)';
        g.shadowColor = 'rgba(255,150,80,0.5)';
        g.shadowBlur = 8;
        g.fillText(chars[i], px + pw / 2, y0 + bh * 0.52);
        g.shadowBlur = 0;
      }
      g.restore();
    }

    function drawFlames(g, cx, baseY, halfW, h, t, reduce) {
      const n = 5;
      for (let i = 0; i < n; i += 1) {
        const fx = cx - halfW + (i + 0.5) * ((halfW * 2) / n);
        const flick = reduce ? 1 : 0.72 + 0.28 * Math.sin(t * 0.013 + i * 1.9);
        const fh = (h + (i % 2) * h * 0.25) * flick;
        const fw = (halfW * 2) / n * 0.52;
        const fg = g.createLinearGradient(0, baseY, 0, baseY - fh);
        fg.addColorStop(0, 'rgba(255,84,40,0.9)');
        fg.addColorStop(0.55, 'rgba(255,150,60,0.85)');
        fg.addColorStop(1, 'rgba(255,232,150,0.1)');
        g.fillStyle = fg;
        g.beginPath();
        g.moveTo(fx - fw * 0.5, baseY);
        g.quadraticCurveTo(fx - fw * 0.7, baseY - fh * 0.55, fx, baseY - fh);
        g.quadraticCurveTo(fx + fw * 0.7, baseY - fh * 0.55, fx + fw * 0.5, baseY);
        g.closePath();
        g.fill();
      }
      if (!reduce) {
        for (let i = 0; i < 3; i += 1) {
          const phase = ((t * 0.0005 + i / 3) % 1 + 1) % 1;
          const ex = cx + Math.sin(t * 0.002 + i * 2.4) * halfW * 0.7;
          const ey = baseY - h * 0.6 - phase * h * 1.9;
          g.fillStyle = `rgba(255,214,120,${(1 - phase) * 0.65})`;
          g.beginPath();
          g.arc(ex, ey, 1.3, 0, Math.PI * 2);
          g.fill();
        }
      }
    }

    function drawMascot(g, cx, baseY, size, t, reduce) {
      const s = size;
      const bob = reduce ? 0 : Math.sin(t * 0.0022) * 2.2;
      const wave = reduce ? 0.2 : Math.sin(t * 0.0045) * 0.3;
      g.save();
      g.translate(cx, baseY + bob);
      // 影子
      g.fillStyle = 'rgba(0,0,0,0.32)';
      g.beginPath();
      g.ellipse(0, 2, s * 0.62, s * 0.12, 0, 0, Math.PI * 2);
      g.fill();
      // 尾巴
      g.strokeStyle = '#e9c89e';
      g.lineWidth = s * 0.12;
      g.lineCap = 'round';
      g.beginPath();
      g.moveTo(s * 0.4, -s * 0.18);
      g.quadraticCurveTo(s * 0.78, -s * 0.3, s * 0.66 + wave * s * 0.12, -s * 0.62);
      g.stroke();
      g.strokeStyle = '#c97a4a';
      g.lineWidth = s * 0.04;
      g.beginPath();
      g.moveTo(s * 0.52, -s * 0.28);
      g.quadraticCurveTo(s * 0.72, -s * 0.4, s * 0.66, -s * 0.58);
      g.stroke();
      // 身体（团子形）
      const body = g.createLinearGradient(0, -s * 1.1, 0, 0);
      body.addColorStop(0, '#fff4e2');
      body.addColorStop(0.7, '#ffe3c2');
      body.addColorStop(1, '#eec594');
      g.fillStyle = body;
      g.beginPath();
      g.ellipse(0, -s * 0.52, s * 0.52, s * 0.58, 0, 0, Math.PI * 2);
      g.fill();
      g.strokeStyle = 'rgba(96,52,24,0.4)';
      g.lineWidth = 2;
      g.stroke();
      // 肚皮
      g.fillStyle = 'rgba(255,252,244,0.85)';
      g.beginPath();
      g.ellipse(0, -s * 0.44, s * 0.32, s * 0.4, 0, 0, Math.PI * 2);
      g.fill();
      // 铃铛项圈
      g.strokeStyle = '#d23b28';
      g.lineWidth = s * 0.09;
      g.beginPath();
      g.ellipse(0, -s * 0.86, s * 0.44, s * 0.13, 0, 0.1, Math.PI - 0.1);
      g.stroke();
      g.fillStyle = '#ffd15c';
      g.beginPath();
      g.arc(0, -s * 0.74, s * 0.11, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = 'rgba(96,52,24,0.6)';
      g.fillRect(-s * 0.05, -s * 0.76, s * 0.1, s * 0.03);
      // 耳朵
      g.fillStyle = '#ffe9cf';
      g.strokeStyle = 'rgba(96,52,24,0.4)';
      g.lineWidth = 2;
      for (const dir of [-1, 1]) {
        g.beginPath();
        g.moveTo(dir * s * 0.2, -s * 1.3);
        g.lineTo(dir * s * 0.4, -s * 1.58);
        g.lineTo(dir * s * 0.46, -s * 1.26);
        g.closePath();
        g.fill();
        g.stroke();
        g.fillStyle = '#ffb6a8';
        g.beginPath();
        g.moveTo(dir * s * 0.3, -s * 1.34);
        g.lineTo(dir * s * 0.39, -s * 1.5);
        g.lineTo(dir * s * 0.42, -s * 1.32);
        g.closePath();
        g.fill();
        g.fillStyle = '#ffe9cf';
      }
      // 头
      const head = g.createRadialGradient(-s * 0.12, -s * 1.28, 2, 0, -s * 1.14, s * 0.56);
      head.addColorStop(0, '#fff8ec');
      head.addColorStop(0.75, '#ffe6c6');
      head.addColorStop(1, '#efc493');
      g.fillStyle = head;
      g.beginPath();
      g.ellipse(0, -s * 1.14, s * 0.5, s * 0.44, 0, 0, Math.PI * 2);
      g.fill();
      g.strokeStyle = 'rgba(96,52,24,0.4)';
      g.lineWidth = 2;
      g.stroke();
      // 厨师帽
      g.fillStyle = '#fffdf7';
      g.strokeStyle = 'rgba(96,52,24,0.3)';
      roundRect(g, -s * 0.28, -s * 1.72, s * 0.56, s * 0.3, s * 0.08);
      g.fill();
      g.stroke();
      g.beginPath();
      g.arc(-s * 0.2, -s * 1.74, s * 0.19, Math.PI * 0.95, Math.PI * 2.05);
      g.arc(0, -s * 1.84, s * 0.22, Math.PI * 0.9, Math.PI * 2.08);
      g.arc(s * 0.2, -s * 1.74, s * 0.19, Math.PI * 0.92, Math.PI * 2.02);
      g.closePath();
      g.fill();
      g.stroke();
      // 脸：眯眼 + 腮红 + 鼻子 + 嘴
      g.strokeStyle = '#3a2014';
      g.lineWidth = Math.max(2, s * 0.035);
      g.lineCap = 'round';
      for (const dir of [-1, 1]) {
        g.beginPath();
        g.arc(dir * s * 0.19, -s * 1.08, s * 0.085, Math.PI * 1.12, Math.PI * 1.88);
        g.stroke();
      }
      g.fillStyle = 'rgba(255,128,130,0.5)';
      for (const dir of [-1, 1]) {
        g.beginPath();
        g.ellipse(dir * s * 0.32, -s * 0.98, s * 0.09, s * 0.055, 0, 0, Math.PI * 2);
        g.fill();
      }
      g.fillStyle = '#f08a7a';
      g.beginPath();
      g.moveTo(-s * 0.045, -s * 1.02);
      g.lineTo(s * 0.045, -s * 1.02);
      g.lineTo(0, -s * 0.965);
      g.closePath();
      g.fill();
      g.strokeStyle = '#3a2014';
      g.lineWidth = Math.max(1.6, s * 0.026);
      g.beginPath();
      g.arc(-s * 0.045, -s * 0.94, s * 0.05, 0, Math.PI * 0.9);
      g.stroke();
      g.beginPath();
      g.arc(s * 0.045, -s * 0.94, s * 0.05, Math.PI * 0.1, Math.PI);
      g.stroke();
      // 胡须
      g.strokeStyle = 'rgba(58,32,20,0.55)';
      g.lineWidth = 1.4;
      for (const dir of [-1, 1]) {
        for (let k = -1; k <= 1; k += 1) {
          g.beginPath();
          g.moveTo(dir * s * 0.26, -s * 1.01 + k * s * 0.035);
          g.lineTo(dir * s * 0.52, -s * 1.05 + k * s * 0.09);
          g.stroke();
        }
      }
      // 举起的爪子（招财）
      g.save();
      g.translate(s * 0.52, -s * 0.72);
      g.rotate(-0.35 + wave);
      g.fillStyle = '#fff2df';
      g.strokeStyle = 'rgba(96,52,24,0.4)';
      g.lineWidth = 2;
      g.beginPath();
      g.ellipse(s * 0.06, -s * 0.22, s * 0.15, s * 0.24, 0, 0, Math.PI * 2);
      g.fill();
      g.stroke();
      g.strokeStyle = 'rgba(96,52,24,0.45)';
      g.lineWidth = 1.4;
      for (let k = -1; k <= 1; k += 1) {
        g.beginPath();
        g.moveTo(s * 0.02 + k * s * 0.06, -s * 0.36);
        g.lineTo(s * 0.02 + k * s * 0.06, -s * 0.25);
        g.stroke();
      }
      g.restore();
      // 另一只爪子搭在肚皮上
      g.fillStyle = '#fff2df';
      g.strokeStyle = 'rgba(96,52,24,0.4)';
      g.lineWidth = 2;
      g.beginPath();
      g.ellipse(-s * 0.16, -s * 0.58, s * 0.14, s * 0.12, 0.25, 0, Math.PI * 2);
      g.fill();
      g.stroke();
      // 小木牌
      g.save();
      g.fillStyle = '#7a4a2a';
      roundRect(g, -s * 0.42, -s * 0.14, s * 0.84, s * 0.26, 4);
      g.fill();
      g.strokeStyle = 'rgba(255,220,160,0.5)';
      g.lineWidth = 1;
      g.stroke();
      g.fillStyle = '#ffe6b8';
      g.font = `800 ${Math.max(9, s * 0.17)}px "Microsoft YaHei UI","Microsoft YaHei","PingFang SC",sans-serif`;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText('团子', 0, -s * 0.02);
      g.restore();
      g.restore();
    }

    /* =====================================================================
     * 粒子/飘字（前景 Canvas）
     * ===================================================================== */
    function drawFx(dt) {
      if (!fx || S.w <= 0 || S.h <= 0) return;
      const g = fx;
      g.clearRect(0, 0, S.w, S.h);
      const ps = S.particles;
      for (let i = ps.length - 1; i >= 0; i -= 1) {
        const p = ps[i];
        if (p.delay > 0) {
          p.delay -= dt;
          continue;
        }
        p.life += dt;
        if (p.life >= p.maxLife) {
          ps.splice(i, 1);
          continue;
        }
        // 更新
        p.vy += (p.g || 0) * dt;
        const drag = p.drag == null ? 1 : p.drag;
        p.vx *= Math.pow(drag, dt * 60);
        p.vy *= Math.pow(drag, dt * 60);
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        if (p.vr) p.rot = (p.rot || 0) + p.vr * dt;
      }
      for (let i = 0; i < ps.length; i += 1) {
        const p = ps[i];
        if (p.delay > 0) continue;
        const k = p.life / p.maxLife;
        const a = k < 0.08 ? k / 0.08 : k > 0.7 ? Math.max(0, 1 - (k - 0.7) / 0.3) : 1;
        g.save();
        g.globalAlpha = clamp(a, 0, 1);
        if (p.kind === 'text') {
          g.font = `${p.weight || 800} ${p.size}px "Microsoft YaHei UI","Microsoft YaHei","PingFang SC","Noto Sans SC",sans-serif`;
          g.textAlign = 'center';
          g.textBaseline = 'middle';
          g.lineWidth = Math.max(3, p.size * 0.2);
          g.strokeStyle = p.stroke || 'rgba(24,10,8,0.85)';
          g.lineJoin = 'round';
          g.strokeText(p.text, p.x, p.y);
          g.fillStyle = p.color;
          g.fillText(p.text, p.x, p.y);
        } else if (p.kind === 'coin') {
          g.translate(p.x, p.y);
          g.rotate(p.rot || 0);
          const sq = 0.55 + 0.45 * Math.abs(Math.cos(p.life * 9 + (p.rot || 0)));
          g.scale(1, sq);
          g.fillStyle = '#a8641a';
          g.beginPath();
          g.arc(0, 0, p.size, 0, Math.PI * 2);
          g.fill();
          g.fillStyle = p.color;
          g.beginPath();
          g.arc(0, -1.2, p.size * 0.86, 0, Math.PI * 2);
          g.fill();
          g.strokeStyle = 'rgba(120,62,10,0.75)';
          g.lineWidth = 1.5;
          g.beginPath();
          g.arc(0, -1.2, p.size * 0.62, 0, Math.PI * 2);
          g.stroke();
          g.fillStyle = '#8a4a0c';
          g.font = `900 ${Math.round(p.size * 1.05)}px "Bahnschrift","Arial Narrow",sans-serif`;
          g.textAlign = 'center';
          g.textBaseline = 'middle';
          g.fillText('¥', 0, -1);
        } else if (p.kind === 'star') {
          g.translate(p.x, p.y);
          g.rotate(p.rot || 0);
          g.fillStyle = p.color;
          g.shadowColor = p.color;
          g.shadowBlur = 8;
          const r = p.size * 1.5;
          g.beginPath();
          for (let k2 = 0; k2 < 8; k2 += 1) {
            const rr = k2 % 2 === 0 ? r : r * 0.32;
            const ang = (k2 * Math.PI) / 4;
            const px = Math.cos(ang) * rr;
            const py = Math.sin(ang) * rr;
            if (k2 === 0) g.moveTo(px, py);
            else g.lineTo(px, py);
          }
          g.closePath();
          g.fill();
        } else if (p.kind === 'spark') {
          g.fillStyle = p.color;
          g.shadowColor = p.color;
          g.shadowBlur = 10;
          g.beginPath();
          g.arc(p.x, p.y, p.size * (0.5 + (1 - k) * 0.6), 0, Math.PI * 2);
          g.fill();
        } else if (p.kind === 'puff') {
          g.fillStyle = p.color;
          g.globalAlpha *= 0.28;
          g.beginPath();
          g.arc(p.x, p.y, p.size * (0.8 + k * 1.1), 0, Math.PI * 2);
          g.fill();
        } else if (p.kind === 'confetti') {
          g.translate(p.x, p.y);
          g.rotate(p.rot || 0);
          g.fillStyle = p.color;
          g.fillRect(-p.size / 2, -p.size / 4, p.size, p.size * (0.4 + 0.3 * Math.abs(Math.sin(p.life * 7 + p.size))));
        }
        g.restore();
      }
    }

    /* =====================================================================
     * HUD / 小票 DOM
     * ===================================================================== */
    function syncHud(sn) {
      const playing = sn.phase === 'playing';
      const inter = sn.phase === 'intermission';
      setText(refs.nightNo, clamp(Math.round(num(sn.night, 1)), 1, 3));
      setText(refs.nightName, sn.nightName || '');
      heartText(sn.reputation);
      setText(refs.goal, `¥${num(sn.nightGoal, 0)}`);
      setText(refs.comboN, Math.max(0, num(sn.combo, 0)));
      setText(refs.comboMult, `×${Number(num(sn.comboMult, 1)).toFixed(2).replace(/0$/, '')}`);
      if (refs.combo) {
        const c = num(sn.combo, 0);
        toggle(refs.combo, 'is-hot', c >= 3);
        toggle(refs.combo, 'is-blazing', c >= 10);
      }
      setText(refs.total, `累计 ¥${num(sn.totalRevenue, 0)}`);
      toggle(refs.lastcall, 'is-on', !!sn.lastCall && playing);
      if (refs.lastcall) refs.lastcall.hidden = !(!!sn.lastCall && playing);
      toggle(refs.revBox, 'is-done', num(sn.nightRevenue, 0) >= num(sn.nightGoal, 1) && num(sn.nightGoal, 0) > 0);
      toggle(root, 'is-blackout', num(sn.blackoutMs, 0) > 0 && playing);
      toggle(root, 'is-lastcall', !!sn.lastCall && playing);
      toggle(root, 'is-inter', inter);
      // 数字滚动感：变化时触发脉冲
      const rev = num(sn.nightRevenue, 0);
      if (S.prev.revenue !== rev && S.prev.phase === 'playing') pulseClass(refs.revNum, 'is-bump');
      if (S.prev.combo !== num(sn.combo, 0) && num(sn.combo, 0) > S.prev.combo) pulseClass(refs.combo, 'is-bump');
      if (S.prev.rep !== 0 && num(sn.reputation, 0) < S.prev.rep) pulseClass(refs.hearts, 'is-hurt');
      // 弹幕/横幅自动到期由主循环处理
      S.prev.combo = num(sn.combo, 0);
      S.prev.rep = num(sn.reputation, 0);
      S.prev.revenue = rev;
    }

    function stepChipsHtml(o) {
      let out = '';
      for (let i = 0; i < o.steps.length; i += 1) {
        const st = o.steps[i];
        let cls = 'is-todo';
        if (i < o.cur) cls = 'is-done';
        else if (i === o.cur) cls = o.doing ? 'is-now is-doing' : 'is-now';
        const icon = st.a === 'cook' && i === o.cur && o.doing ? '🔥' : STEP_ICON[st.a] || '•';
        out += `<li class="nk-step ${cls}" data-a="${escapeHtml(st.a)}" title="${escapeHtml(STEP_LABEL[st.a] || st.a)}">
          <i aria-hidden="true">${icon}</i><b>${escapeHtml(STEP_SHORT[st.a] || st.a)}</b><em>${escapeHtml(STEP_LABEL[st.a] || st.a)}</em>
        </li>`;
      }
      return out;
    }

    function heatMeterHtml(o, st) {
      const cm = Math.max(1, num(st.cookMs, 1));
      const pm = Math.max(1, num(st.perfectMs, 0));
      const bm = Math.max(cm + pm + 1, num(st.burnMs, cm + pm + 500));
      const early = clamp((cm / bm) * 100, 0, 100);
      const perfect = clamp((pm / bm) * 100, 0, 100 - early);
      const over = Math.max(0, 100 - early - perfect);
      return `<div class="nk-heat" aria-hidden="true">
        <span class="nk-heat__zone nk-heat__zone--early" style="width:${early.toFixed(1)}%"></span>
        <span class="nk-heat__zone nk-heat__zone--perfect" style="width:${perfect.toFixed(1)}%"></span>
        <span class="nk-heat__zone nk-heat__zone--over" style="width:${over.toFixed(1)}%"></span>
        <i class="nk-heat__needle js-needle"></i>
        <span class="nk-heat__burn" title="烧焦线"></span>
      </div>`;
    }

    function btnHtml(action, oid, text, { disabled = false, tone = 'mine', tag = '', opt = null } = {}) {
      const optAttr = opt != null ? ` data-opt="${opt}"` : '';
      return `<button type="button" class="nk-btn nk-btn--${tone}${disabled ? ' is-disabled' : ''}" data-act="${escapeHtml(action)}" data-oid="${oid}"${optAttr}${disabled ? ' disabled' : ''}>
        <span class="nk-btn__txt">${escapeHtml(text)}</span>${tag ? `<span class="nk-btn__tag">${escapeHtml(tag)}</span>` : ''}
      </button>`;
    }

    function stageActionHtml(o, sn, st) {
      const me = mySlot;
      const busy = !!(sn.handsBusy && sn.handsBusy[me]);
      const a = st.a;
      if (a === 'chop' || a === 'plate' || a === 'serve') {
        const mine = me === 0;
        const tone = mine ? 'mine' : 'cross';
        const label = a === 'chop' ? '切配' : a === 'plate' ? '装盘' : '出餐';
        const doingLabel = a === 'chop' ? '切配中…' : a === 'plate' ? '装盘中…' : '上菜中…';
        let prog = '';
        if (o.doing) {
          prog = '<div class="nk-prog" aria-hidden="true"><i class="js-prog-fill"></i></div>';
          return `${prog}${btnHtml(a, o.id, doingLabel, { disabled: true, tone, tag: '进行中' })}`;
        }
        let disabled = false;
        let tag = mine ? '拿手' : '跨界×2';
        if (busy) {
          disabled = true;
          tag = '手上有活';
        } else if (a === 'chop' && sn.chopBusy) {
          disabled = true;
          tag = '占台中';
        } else if (a === 'plate' && sn.plateBusy) {
          disabled = true;
          tag = '占台中';
        } else if (a === 'serve' && num(sn.serveUsed, 0) >= num(sn.serveCap, SERVE_CAP)) {
          disabled = true;
          tag = '出餐满';
        }
        return btnHtml(a, o.id, label, { disabled, tone, tag });
      }
      if (a === 'cook') {
        if (me !== 1) {
          // 炉火只认掌勺：砧板师傅看得到火候，但碰不了锅
          return `<div class="nk-wait">${o.doing ? '🔥 掌勺正在看火…' : '🍳 等掌勺下锅…'}</div>`;
        }
        if (!o.doing) {
          let disabled = false;
          let tag = '掌勺';
          if (busy) {
            disabled = true;
            tag = '手上有活';
          } else if (num(sn.cookUsed, 0) >= num(sn.cookCap, 2)) {
            disabled = true;
            tag = '炉眼满';
          }
          return btnHtml('cook', o.id, '下锅', { disabled, tone: 'wok', tag });
        }
        return btnHtml('cook', o.id, '起锅', { disabled: busy, tone: 'wok', tag: busy ? '手上有活' : '看准窗口' });
      }
      if (a === 'season') {
        const opts = Array.isArray(st.opts) ? st.opts : [];
        const req = clamp(Math.round(num(st.req, 0)), 0, Math.max(0, opts.length - 1));
        const optsHtml = opts
          .map((name, i) => {
            const ic = SEASON_ICONS[i] || '•';
            return `<button type="button" class="nk-opt" data-act="season" data-oid="${o.id}" data-opt="${i}" style="--oc:${SEASON_COLORS[i] || '#f2dfc8'}"><span aria-hidden="true">${ic}</span><b>${escapeHtml(name)}</b></button>`;
          })
          .join('');
        return `<div class="nk-season">
          <span class="nk-season__req">要求口味：<b class="js-season-req">${escapeHtml(opts[req] || '')}</b></span>
          <div class="nk-season__opts">${optsHtml}</div>
          <span class="nk-season__tip">${me === 0 ? '随手调味 · 选错 = 上错' : '搭档忙时可帮忙调味 · 选错要背锅'}</span>
        </div>`;
      }
      if (a === 'duo') {
        const wm = Math.max(1, num(st.windowMs, 3000));
        const bar = `<div class="nk-duo" aria-hidden="true"><div class="nk-duo__track"><i class="js-duo-fill"></i></div><span class="js-duo-text">一人先按，另一人 3 秒内接勺</span></div>`;
        if (o.duoBy === -1 || o.duoBy == null) {
          return `${bar}${btnHtml('duo', o.id, '合勺', { disabled: busy, tone: 'duo', tag: busy ? '手上有活' : '双人' })}`;
        }
        if (o.duoBy === me) {
          return `${bar}${btnHtml('duo', o.id, '等搭档接勺…', { disabled: true, tone: 'duo', tag: '窗口倒计时' })}`;
        }
        return `${bar}${btnHtml('duo', o.id, '接勺！', { disabled: busy, tone: 'duo', tag: busy ? '手上有活' : '现在！' })}`;
      }
      return '';
    }

    function cardSig(o, sn) {
      const st = o.steps[o.cur] || {};
      return [
        o.cur,
        o.doing ? 1 : 0,
        o.duoBy == null ? -1 : o.duoBy,
        st.a || '',
        Math.round(num(st.perfectMs, 0)),
        o.vip || '',
        o.urged ? 1 : 0,
        o.cross ? 1 : 0,
        o.wrong || 0,
        sn.chopBusy ? 1 : 0,
        sn.plateBusy ? 1 : 0,
        Math.round(num(sn.cookUsed, 0)),
        Math.round(num(sn.cookCap, 0)),
        Math.round(num(sn.serveUsed, 0)),
        sn.handsBusy && sn.handsBusy[mySlot] ? 1 : 0,
        num(sn.blackoutMs, 0) > 0 ? 1 : 0,
      ].join('|');
    }

    function cardInnerHtml(o, sn) {
      const st = o.steps[o.cur] || { a: 'serve' };
      const vip = o.vip === 'critic';
      const badges = [];
      if (vip) badges.push('<span class="nk-badge nk-badge--vip">🕵️ 神秘食客</span>');
      if (o.urged) badges.push('<span class="nk-badge nk-badge--urge">⏰ 催单</span>');
      if (o.cross) badges.push('<span class="nk-badge nk-badge--cross">🤝 跨界帮忙</span>');
      if (o.wrong > 0) badges.push('<span class="nk-badge nk-badge--wrong">上错过</span>');
      const badgeHtml = badges.length ? `<div class="nk-ticket__badges">${badges.join('')}</div>` : '';
      const doLabel = o.doing ? '进行中' : '';
      return `
        <header class="nk-ticket__head">
          <span class="nk-ticket__cust-ico" aria-hidden="true">${escapeHtml(o.cust && o.cust.i ? o.cust.i : '🙂')}</span>
          <span class="nk-ticket__cust-name">${escapeHtml(o.cust && o.cust.n ? o.cust.n : '客人')}</span>
          <span class="nk-ticket__no">#${pad2(o.id)}</span>
        </header>
        <div class="nk-ticket__dish">
          <span class="nk-ticket__dish-ico" aria-hidden="true">${escapeHtml(o.icon || '🍽️')}</span>
          <b class="nk-ticket__dish-name">${escapeHtml(o.name || '料理')}</b>
          <span class="nk-ticket__price" title="售价 · 小费另算">¥${Math.round(num(o.price, 0))}</span>
        </div>
        ${badgeHtml}
        <div class="nk-ticket__pat">
          <div class="nk-ticket__pat-track" role="presentation"><i class="js-pat-fill"></i></div>
          <span class="nk-ticket__pat-text js-pat-text">0:30</span>
        </div>
        <ol class="nk-ticket__steps" aria-label="菜谱步骤">${stepChipsHtml(o)}</ol>
        <div class="nk-ticket__stage">
          <p class="nk-ticket__hint js-hint"></p>
          ${st.a === 'cook' ? heatMeterHtml(o, st) : ''}
          ${stageActionHtml(o, sn, st)}
        </div>`;
    }

    function queryRefs(rec) {
      const el = rec.el;
      rec.refs = {
        patFill: el.querySelector('.js-pat-fill'),
        patText: el.querySelector('.js-pat-text'),
        hint: el.querySelector('.js-hint'),
        progFill: el.querySelector('.js-prog-fill'),
        needle: el.querySelector('.js-needle'),
        duoFill: el.querySelector('.js-duo-fill'),
        duoText: el.querySelector('.js-duo-text'),
        mainBtn: el.querySelector('.nk-btn'),
        stage: el.querySelector('.nk-ticket__stage'),
      };
      rec.zone = '';
      rec.zoneKey = '';
    }

    function staticHint(o, st) {
      if (o.doing) return '进行中…';
      if (st.a === 'chop') return mySlot === 0 ? '待切配：点「切配」' : '等砧板师傅切配（可跨界 ×2）';
      if (st.a === 'cook') return mySlot === 1 ? '待下锅：点「下锅」开始看火' : '等掌勺下锅看火…';
      if (st.a === 'plate') return mySlot === 0 ? '待装盘：点「装盘」' : '等砧板师傅装盘（可跨界 ×2）';
      if (st.a === 'season') return '待调味：看清客人要的口味';
      if (st.a === 'duo') return '需两人合勺：一人先按，另一人 3 秒内接勺';
      if (st.a === 'serve') return mySlot === 1 ? '待出餐：点「出餐」端上桌' : '等掌勺出餐（可跨界 ×2）';
      return '';
    }

    function rebuildCard(rec, o, sn) {
      rec.sig = cardSig(o, sn);
      rec.order = o;
      rec.refs = {};
      rec.el.innerHTML = cardInnerHtml(o, sn);
      queryRefs(rec);
      const st = o.steps[o.cur] || { a: 'serve' };
      rec.el.dataset.focus = st.a;
      rec.el.classList.toggle('is-vip', o.vip === 'critic');
      rec.el.classList.toggle('is-urged', !!o.urged);
      if (rec.refs.hint) {
        const h = staticHint(o, st);
        rec.refs.hint.textContent = h;
        rec.refs.hint._nkTxt = h;
      }
    }

    function clearTickets() {
      for (const rec of S.cards.values()) {
        if (rec.el && rec.el.parentNode) rec.el.parentNode.removeChild(rec.el);
      }
      S.cards.clear();
    }

    function syncTickets(sn) {
      if (!sn || sn.phase !== 'playing') {
        if (S.cards.size) clearTickets();
        return;
      }
      const seen = new Set();
      const list = Array.isArray(sn.orders) ? sn.orders : [];
      for (const o of list) {
        if (!o || !Number.isInteger(o.id)) continue;
        seen.add(o.id);
        let rec = S.cards.get(o.id);
        if (!rec) {
          const el = document.createElement('article');
          el.className = 'nk-ticket is-new';
          el.dataset.oid = String(o.id);
          rec = { id: o.id, el, sig: '', order: o, refs: {}, zone: '' };
          S.cards.set(o.id, rec);
          refs.tickets.appendChild(rec.el);
          rebuildCard(rec, o, sn);
        } else {
          const sig = cardSig(o, sn);
          if (sig !== rec.sig) rebuildCard(rec, o, sn);
          else rec.order = o;
          rec.el.classList.toggle('is-vip', o.vip === 'critic');
          rec.el.classList.toggle('is-urged', !!o.urged);
          const st = o.steps[o.cur];
          if (st) rec.el.dataset.focus = st.a;
        }
      }
      for (const [id, rec] of Array.from(S.cards.entries())) {
        if (!seen.has(id)) {
          if (rec.el.parentNode) rec.el.parentNode.removeChild(rec.el);
          S.cards.delete(id);
        }
      }
    }

    /* ------------------------------ 收工升级层 ------------------------------ */
    function offerCardHtml(o, it) {
      const mine = it.picks[mySlot] === o.id;
      const partnerPick = it.picks[otherSlot];
      const partner = partnerPick === o.id;
      const lv = Math.max(0, Math.min(o.maxLevel, Math.round(num(o.level, 0))));
      const max = Math.max(1, Math.round(num(o.maxLevel, 1)));
      const dots = `${'●'.repeat(lv)}${'○'.repeat(Math.max(0, max - lv))}`;
      const disabled = it.picks[mySlot] != null || it.ready || o.atMax;
      const marks = [];
      if (mine) marks.push('<i class="nk-mark nk-mark--me">你已选</i>');
      if (partner) marks.push('<i class="nk-mark nk-mark--other">搭档已选</i>');
      if (o.atMax) marks.push('<i class="nk-mark nk-mark--max">已满级</i>');
      return `<button type="button" class="nk-offer" data-offer-id="${escapeHtml(o.id)}" data-mine="${mine ? 1 : 0}" data-partner="${partner ? 1 : 0}" data-max="${o.atMax ? 1 : 0}"${disabled ? ' disabled' : ''} aria-pressed="${mine ? 'true' : 'false'}">
        <span class="nk-offer__top"><span class="nk-offer__ico" aria-hidden="true">${escapeHtml(o.icon || '⬆️')}</span><span class="nk-offer__name">${escapeHtml(o.name)}</span><span class="nk-offer__lv" aria-label="等级 ${lv}/${max}">${dots}</span></span>
        <span class="nk-offer__desc">${escapeHtml(o.desc)}</span>
        <span class="nk-offer__marks">${marks.join('')}</span>
      </button>`;
    }

    function interSigOf(sn) {
      const it = sn.intermission;
      if (!it) return '';
      return JSON.stringify({
        n: sn.night,
        rev: sn.nightRevenue,
        served: sn.nightServed,
        perfect: sn.nightPerfect,
        rep: sn.reputation,
        tips: sn.tipsTotal,
        offers: (it.offers || []).map((o) => [o.id, o.level, o.maxLevel, o.atMax]),
        picks: it.picks,
        ready: it.ready,
        auto: it.auto,
      });
    }

    function syncIntermission(sn) {
      const it = sn && sn.phase === 'intermission' ? sn.intermission : null;
      if (!it) {
        if (S.interOpen) {
          S.interOpen = false;
          refs.inter.hidden = true;
          refs.interCards.classList.remove('is-in');
        }
        S.interSig = '';
        return;
      }
      let justOpened = false;
      if (!S.interOpen) {
        S.interOpen = true;
        justOpened = true;
        refs.inter.hidden = false;
      }
      const sig = interSigOf(sn);
      if (sig !== S.interSig) {
        S.interSig = sig;
        const night = clamp(Math.round(num(sn.night, 1)), 1, 3);
        const next = Math.min(3, night + 1);
        setText(refs.interTitle, `第 ${night} 晚 · 收工！`);
        const it2 = sn.intermission;
        let stats = `本晚营业额 ¥${num(sn.nightRevenue, 0)} / 目标 ¥${num(sn.nightGoal, 0)} ✓　出餐 ${num(sn.nightServed, 0)} 单 · 完美 ${num(sn.nightPerfect, 0)} 单　口碑 ${num(sn.reputation, 0)}/5　累计 ¥${num(sn.totalRevenue, 0)}`;
        if (it2.auto) stats = `升级池已经全部满级啦！　${stats}`;
        setText(refs.interStats, stats);
        refs.interCards.innerHTML = (it2.offers || []).map((o) => offerCardHtml(o, it2)).join('');
        const myPick = it2.picks[mySlot];
        const otherPick = it2.picks[otherSlot];
        const nameOf = (id) => {
          const found = (it2.offers || []).find((o) => o.id === id);
          return found ? found.name : id || '';
        };
        let picksTxt;
        if (it2.ready) picksTxt = it2.auto ? '升级池已满 · 马上开市…' : '两人都选好了 · 马上开市…';
        else picksTxt = `你：${myPick ? nameOf(myPick) : '还没选'}　·　搭档：${otherPick ? nameOf(otherPick) : '还没选'}`;
        setText(refs.interPicks, picksTxt);
        if (refs.interHint) {
          refs.interHint.textContent = it2.ready
            ? '升级将在开市时生效'
            : myPick
              ? '已锁定，等搭档选择；超时会自动补选'
              : `选出你今晚想添置的升级；距离第 ${next} 晚开市还有倒计时`;
        }
        // 入场动画只在刚进入收工升级时播放一次；之后选卡/搭档选卡的局部刷新不再重放，避免闪屏
        if (justOpened) {
          refs.interCards.classList.remove('is-in');
          void refs.interCards.offsetWidth;
          refs.interCards.classList.add('is-in');
          S.timers.push(
            setTimeout(() => {
              if (!S.destroyed) refs.interCards.classList.remove('is-in');
            }, 520),
          );
        }
      }
    }

    /* ------------------------------ 动态刷新（每帧） ------------------------------ */
    function tickHudDynamic(now) {
      const sn = S.snap;
      if (!sn) return;
      const live = sn.phase === 'playing' ? clamp(now - S.stateAt, 0, 100) : 0;
      let timerTxt = '00:00';
      let timerPct = 0;
      if (sn.phase === 'playing') {
        const rem = Math.max(0, num(sn.remainingMs, 0) - live);
        timerTxt = fmtClock(rem);
        timerPct = clamp((rem / Math.max(1, num(sn.nightMs, 1))) * 100, 0, 100);
        toggle(refs.timerBox, 'is-final', rem <= 10000);
      } else if (sn.phase === 'intermission') {
        timerTxt = '收工';
        toggle(refs.timerBox, 'is-final', false);
      } else {
        timerTxt = '打烊';
        toggle(refs.timerBox, 'is-final', false);
      }
      setText(refs.timer, timerTxt);
      setW(refs.timerFill, timerPct);
      // 本晚营业额
      const goal = Math.max(1, num(sn.nightGoal, 1));
      const rev = num(sn.nightRevenue, 0);
      setText(refs.revNum, `¥${rev}`);
      setW(refs.revFill, clamp((rev / goal) * 100, 0, 100));
      // 停电倒计时
      const bo = Math.max(0, num(sn.blackoutMs, 0) - live);
      if (bo > 0) setText(refs.blackoutLeft, `${(bo / 1000).toFixed(1)}s`);
      // 收工升级倒计时
      if (sn.phase === 'intermission' && sn.intermission) {
        const rem = Math.max(0, num(sn.intermission.remainingMs, 0) - live);
        setText(refs.interClock, itClockTxt(rem));
        toggle(refs.inter, 'is-ready', !!sn.intermission.ready);
      }
      // 横幅到期
      if (refs.banner && !refs.banner.hidden && now > S.bannerUntil) hideBanner();
    }

    function itClockTxt(ms) {
      const total = Math.max(0, Math.ceil(ms / 1000));
      return `0:${pad2(total)}`;
    }

    function tickTicketsDynamic(now) {
      const sn = S.snap;
      if (!sn || sn.phase !== 'playing' || !S.cards.size) return;
      const live = clamp(now - S.stateAt, 0, 100);
      const frozen = num(sn.blackoutMs, 0) > 0;
      for (const rec of S.cards.values()) {
        const o = rec.order;
        if (!o) continue;
        const st = o.steps && o.steps[o.cur];
        if (!st) continue;
        const refsC = rec.refs;
        // 顾客耐心
        const serving = !!o.doing && st.a === 'serve';
        const pat = Math.max(0, num(o.pat, 0) - (serving ? 0 : live));
        const pct = clamp(pat / Math.max(1, num(o.patMs, 1)), 0, 1);
        setW(refsC.patFill, pct * 100);
        setText(refsC.patText, fmtPat(pat));
        toggle(rec.el, 'is-low', pct <= 0.3);
        toggle(rec.el, 'is-critical', pct <= 0.13);
        // 切配/装盘/出餐进度
        if (o.doing && (st.a === 'chop' || st.a === 'plate' || st.a === 'serve')) {
          const dur = Math.max(1, num(o.dur, 1));
          const el = num(o.elapsed, 0) + (frozen ? 0 : live);
          setW(refsC.progFill, clamp((el / dur) * 100, 0, 100));
        }
        // 火候
        if (st.a === 'cook') {
          const burnMs = Math.max(1, num(st.burnMs, 1));
          const cookMs = num(st.cookMs, 0);
          const perfectMs = num(st.perfectMs, 0);
          const el = o.doing ? num(o.cookElapsed, 0) + (frozen ? 0 : live) : 0;
          setLeft(refsC.needle, clamp((el / burnMs) * 100, 0, 101));
          let zone = 'idle';
          if (o.doing) {
            if (el < cookMs) zone = 'early';
            else if (el <= cookMs + perfectMs) zone = 'perfect';
            else if (el <= burnMs) zone = 'over';
            else zone = 'burn';
          }
          const zoneKey = `${zone}${frozen && o.doing ? ':f' : ''}`;
          if (rec.zoneKey !== zoneKey) {
            rec.zoneKey = zoneKey;
            if (refsC.hint) {
              let txt = '';
              if (frozen && o.doing) txt = '🕯️ 停电中 · 火候暂停（耐心照掉）';
              else if (zone === 'early') txt = '还没熟，再等等…';
              else if (zone === 'perfect') txt = '✨ 完美火候！快起锅！';
              else if (zone === 'over') txt = '过火了，快起锅！';
              else if (zone === 'burn') txt = '要烧焦了！！';
              else txt = staticHint(o, st);
              refsC.hint.textContent = txt;
              refsC.hint._nkTxt = txt;
              refsC.hint.classList.toggle('is-perfect', zone === 'perfect' && !frozen);
              refsC.hint.classList.toggle('is-hot', zone === 'over' || zone === 'burn' || (frozen && o.doing));
            }
            rec.el.dataset.cookzone = zone;
            if (refsC.mainBtn) {
              toggle(refsC.mainBtn, 'is-window', zone === 'perfect' && !frozen);
              toggle(refsC.mainBtn, 'is-danger', (zone === 'over' || zone === 'burn') && !frozen);
            }
          }
        }
        // 合勺窗口
        if (st.a === 'duo') {
          const win = Math.max(1, num(st.windowMs, 3000));
          if (o.duoBy != null && o.duoBy !== -1) {
            const remain = Math.max(0, num(o.duoMs, 0) - (frozen ? 0 : live));
            setW(refsC.duoFill, clamp((remain / win) * 100, 0, 100));
            setText(refsC.duoText, `合勺窗口 ${(remain / 1000).toFixed(1)}s · 另一人快接勺！`);
          } else {
            setW(refsC.duoFill, 0);
            setText(refsC.duoText, `一人先按，另一人 ${(win / 1000).toFixed(0)} 秒内接勺`);
          }
        }
      }
    }

    function drawOverlayFx(dt) {
      // 闪屏
      if (refs.flash) {
        if (S.flash.a > 0.004) {
          const a = S.flash.a;
          refs.flash.style.opacity = a.toFixed(3);
          refs.flash.style.background = `radial-gradient(ellipse at 50% 42%, rgba(${S.flash.rgb},${(a * 0.55).toFixed(3)}) 0%, rgba(${S.flash.rgb},${(a * 0.9).toFixed(3)}) 100%)`;
          S.flash.a *= Math.pow(0.02, dt);
        } else if (refs.flash.style.opacity !== '0') {
          S.flash.a = 0;
          refs.flash.style.opacity = '0';
        }
      }
      if (S.shake > 0.05) S.shake *= Math.pow(0.005, dt);
      else S.shake = 0;
    }

    /* =====================================================================
     * 服务器状态 / 事件
     * ===================================================================== */
    function handleState(snapshot) {
      if (!snapshot || typeof snapshot !== 'object') return;
      const sn = snapshot;
      const prevPhase = S.prev.phase;
      S.snap = sn;
      S.stateAt = nowPerf();
      S.hasState = true;
      if (refs.boot && !refs.boot.hidden) refs.boot.hidden = true;
      S.over = !!sn.over || sn.phase === 'over';
      root.dataset.phase = sn.phase === 'intermission' ? 'intermission' : sn.over || sn.phase === 'over' ? 'over' : 'playing';
      toggle(root, 'is-over', !!S.over);
      syncHud(sn);
      syncTickets(sn);
      syncIntermission(sn);
      S.prev.phase = sn.phase;
      if (prevPhase !== 'playing' && sn.phase === 'playing') {
        // 开市/新一晚：让粒子/场景慢慢进入状态即可
      }
      // 兜底：若结算事件丢失但快照已结束，也在舞台上给个印章
      if (S.over && refs.stamp && refs.stamp.hidden) showStamp();
    }

    function handleOver(result) {
      S.over = true;
      toggle(root, 'is-over', true);
      root.dataset.phase = 'over';
      if (S.interOpen) {
        S.interOpen = false;
        refs.inter.hidden = true;
      }
      showStamp(result);
      const ok = !!(result && result.stats && !result.stats.failed);
      if (ok) {
        confetti(90);
        flash('255,214,120', 0.28);
        floater('三晚全通！', S.w * 0.5, S.h * 0.36, { color: COLORS.gold, size: 30, life: 1.6, vy: -28 });
      } else {
        flash('255,90,80', 0.22);
        floater('提前打烊…', S.w * 0.5, S.h * 0.36, { color: '#ffb0a0', size: 28, life: 1.5, vy: -24 });
      }
    }

    function showStamp(result) {
      const st = result && result.stats ? result.stats : null;
      let title;
      let sub;
      let failed;
      if (st) {
        failed = !!st.failed;
        title = failed ? '提前打烊' : '三晚全通';
        sub = st.title || '';
      } else {
        failed = false;
        title = '打烊';
        const sn = S.snap;
        sub = sn ? `第 ${num(sn.night, 1)} 晚 · 本晚营业额 ¥${num(sn.nightRevenue, 0)}` : '';
      }
      if (refs.stampTitle) refs.stampTitle.textContent = title;
      if (refs.stampSub) refs.stampSub.textContent = sub;
      if (refs.stamp) {
        refs.stamp.hidden = false;
        refs.stamp.classList.remove('is-fail', 'is-win');
        refs.stamp.classList.add(failed ? 'is-fail' : 'is-win');
        refs.stamp.classList.remove('is-in');
        void refs.stamp.offsetWidth;
        refs.stamp.classList.add('is-in');
      }
    }

    function handleEvent(evt) {
      if (!evt || typeof evt !== 'object') return;
      const type = evt.type;
      const mine = evt.slot === mySlot;
      if (type === 'night-start') {
        const n = clamp(Math.round(num(evt.night, 1)), 1, 3);
        showBanner({
          icon: NIGHT_ICON[n - 1] || '🌙',
          title: `第 ${n} 晚 · ${evt.name || ''}`,
          sub: `${evt.blurb || ''}　目标营业额 ¥${num(evt.goal, 0)}`,
          tone: 'night',
          ms: 2600,
        });
        sfx('ui-open', { gain: 0.3, rate: 1.05 });
        flash(NIGHT_NEON[n - 1].rgb, 0.12);
        return;
      }
      if (type === 'order-new') {
        if (!evt.vip && !evt.rush) sfx('ui-tick', { gain: 0.14, rate: 1.35 });
        return;
      }
      if (type === 'act') {
        if (evt.phase === 'start') {
          if (mine) return;
          if (evt.action === 'chop') sfx2('chop', 'hit', { gain: 0.34, rate: jitter(0.16), pan });
          else if (evt.action === 'plate') sfx('whoosh', { gain: 0.2, rate: 1.25, pan });
          else if (evt.action === 'serve') sfx2('serve', 'powerup', { gain: 0.32, rate: 1, pan });
          else if (evt.action === 'cook') sfx2('sizzle', 'whoosh', { gain: 0.36, rate: 0.95, pan: 0 });
          return;
        }
        if (evt.phase === 'take') {
          if (evt.quality === 'perfect') {
            sfx('perfect', { gain: 0.34 });
            const p = orderAnchor(evt.orderId);
            sparks(p.x, p.y, 6, [COLORS.green, COLORS.gold, COLORS.cream], 130, 2.4, -30);
          } else if (evt.quality === 'early') {
            sfx('miss', { gain: 0.26 });
          } else {
            sfx('good', { gain: 0.2 });
          }
          if (!mine) sfx2('sizzle', 'whoosh', { gain: 0.28, rate: 1.1, pan: 0 });
          return;
        }
        if (evt.action === 'season') {
          if (!mine) sfx('ui-tick', { gain: 0.2, rate: 1.15, pan });
          return;
        }
        if (evt.phase === 'done') {
          if (!mine && evt.action === 'plate') sfx('ui-tick', { gain: 0.14, rate: 1.3 });
          return;
        }
        return;
      }
      if (type === 'duo') {
        if (evt.phase === 'open' && evt.by !== mySlot) sfx('ui-tick', { gain: 0.24, rate: 1.2 });
        if (evt.phase === 'done') {
          sfx('powerup', { gain: 0.32, rate: 1.3 });
          const p = orderAnchor(evt.orderId);
          sparks(p.x, p.y, 10, [COLORS.purple, COLORS.gold, COLORS.cream], 150, 2.6, -40);
        }
        if (evt.phase === 'timeout') sfx('miss', { gain: 0.18 });
        return;
      }
      if (type === 'serve') {
        if (!mine) sfx2('serve', 'powerup', { gain: 0.42, rate: 1 });
        sfx2('coin', 'powerup', { gain: 0.4, rate: jitter(0.16) });
        if (evt.perfect) sfx('great', { gain: 0.34, rate: 1.1 });
        else if (evt.early) sfx('miss', { gain: 0.22 });
        if (evt.combo > 0 && evt.combo % 3 === 0) sfx('combo', { gain: 0.32, rate: 1 + Math.min(0.3, evt.combo * 0.012) });
        const p = orderAnchor(evt.orderId);
        coins(p.x, p.y, evt.perfect ? 8 : 5);
        floater(`+¥${num(evt.coins, 0)}`, p.x, p.y - 14, { color: COLORS.gold, size: 25, life: 1.2, vy: -46 });
        if (evt.combo > 1) {
          floater(`${evt.perfect ? '完美出餐' : '出餐'} ${evt.combo} 连`, p.x, p.y + 14, {
            color: evt.perfect ? COLORS.green : COLORS.cream,
            size: 13,
            life: 1.1,
            delay: 0.06,
            vy: -34,
          });
        }
        if (evt.vip === 'critic') {
          floater('神秘食客满意 +1 口碑', S.w * 0.5, S.h * 0.3, { color: COLORS.gold, size: 16, life: 1.5, vy: -24 });
        }
        if (evt.perfect) {
          sparks(p.x, p.y, 9, [COLORS.gold, COLORS.green, COLORS.cream], 190, 3);
          flash('255,214,120', 0.14);
        }
        return;
      }
      if (type === 'wrong') {
        sfx('ui-error', { gain: 0.5 });
        sfx('fail', { gain: 0.22, rate: 1.1 });
        const p = orderAnchor(evt.orderId);
        floater(`上错口味！要的是「${evt.required || '?'}」`, S.w * 0.5, Math.max(110, p.y - 30), {
          color: '#ff8a78',
          size: 17,
          life: 1.4,
          vy: -26,
        });
        flash('255,90,70', 0.2);
        shake(5);
        showBanner({ icon: '🌶️', title: '上错了口味！', sub: `顾客要「${evt.required || '?'}」· 口碑 -1 · 连击清零`, tone: 'hurt', ms: 1500 });
        return;
      }
      if (type === 'burnt') {
        sfx('fail', { gain: 0.48 });
        sfx('explode', { gain: 0.2, rate: 1.2 });
        const p = orderAnchor(evt.orderId || 0);
        smoke(p.x, p.y, 9);
        floater('烧焦了！', p.x, p.y - 10, { color: '#ff8a70', size: 20, life: 1.3, vy: -40 });
        flash('255,90,60', 0.24);
        shake(8);
        showBanner({ icon: '🔥', title: '烧焦了！', sub: '丢单 · 口碑 -1 · 连击清零', tone: 'hurt', ms: 1500 });
        return;
      }
      if (type === 'expire') {
        sfx('fail', { gain: 0.36, rate: 0.9 });
        const p = orderAnchor(evt.orderId || 0);
        floater(`${evt.name || '客人'}等不及走了…`, p.x, Math.max(110, p.y - 6), { color: '#ffb0a0', size: 15, life: 1.3, vy: -26 });
        flash('255,90,70', 0.14);
        shake(3);
        return;
      }
      if (type === 'event') {
        const kind = evt.kind;
        if (kind === 'rush') {
          const n = Array.isArray(evt.added) ? evt.added.length : 0;
          showBanner({ icon: '📢', title: '爆单！', sub: n > 0 ? `一下涌进 ${n} 张新订单，队列临时上限 6` : '后厨已经堆满了', tone: 'rush', ms: 2400 });
          sfx('alarm', { gain: 0.42, rate: 1.05 });
          sfx('explode', { gain: 0.16, rate: 1.3 });
          flash('255,130,60', 0.22);
          shake(5);
          floater('爆单！', S.w * 0.5, S.h * 0.3, { color: COLORS.amber, size: 30, life: 1.2, vy: -34 });
        } else if (kind === 'urge') {
          showBanner({ icon: '⏰', title: '催单！', sub: '一位客人等急了：耐心大减、小费 +30%', tone: 'urge', ms: 2100 });
          sfx('alarm', { gain: 0.36, rate: 1.2 });
          sfx('ui-tick', { gain: 0.28, rate: 1.4 });
          flash('255,120,160', 0.16);
          if (evt.orderId != null) {
            const p = orderAnchor(evt.orderId);
            floater('催单！', p.x, p.y - 12, { color: '#ff9ab0', size: 19, life: 1.2, vy: -34 });
          }
        } else if (kind === 'blackout') {
          showBanner({ icon: '🕯️', title: '停电了！', sub: '7 秒内动作/火候/合勺全部暂停，但顾客耐心照掉', tone: 'blackout', ms: 2600 });
          sfx('explode', { gain: 0.3, rate: 0.8 });
          sfx('fail', { gain: 0.26, rate: 0.8 });
          sfx('heartbeat', { gain: 0.3 });
          flash('40,70,160', 0.3);
          shake(7);
        } else if (kind === 'critic') {
          showBanner({ icon: '🕵️', title: '神秘食客驾到！', sub: '贵宾单：小费 ×2.5 · 需要两人「合勺」· 服务成功口碑 +1', tone: 'critic', ms: 2900 });
          sfx('spawn', { gain: 0.4, rate: 0.9 });
          sfx('powerup', { gain: 0.32, rate: 1.1 });
          flash('255,214,110', 0.2);
          if (evt.orderId != null) {
            const p = orderAnchor(evt.orderId);
            sparks(p.x, p.y, 14, [COLORS.gold, COLORS.cream, COLORS.purple], 170, 3);
            floater('神秘食客', p.x, p.y - 12, { color: COLORS.gold, size: 17, life: 1.4, vy: -30 });
          }
        } else if (kind === 'blackout-end') {
          showBanner({ icon: '💡', title: '来电了！', sub: '继续出餐，把刚才停掉的进度追回来', tone: 'info', ms: 1400 });
          sfx('powerup', { gain: 0.36, rate: 1.25 });
          sfx('ui-tick', { gain: 0.2, rate: 1.3 });
          flash('255,214,140', 0.12);
        }
        return;
      }
      if (type === 'night-clear') {
        sfx('goal', { gain: 0.46 });
        sfx('combo', { gain: 0.28, rate: 1.1 });
        flash('255,200,110', 0.22);
        confetti(46);
        floater('收工！', S.w * 0.5, S.h * 0.32, { color: COLORS.gold, size: 30, life: 1.3, vy: -30 });
        return;
      }
      if (type === 'pick') {
        if (evt.slot !== mySlot) sfx('ui-tick', { gain: 0.26, rate: 1.15 });
        return;
      }
      if (type === 'picks-ready') {
        sfx('ui-ready', { gain: 0.3 });
        return;
      }
      if (type === 'upgrade') {
        sfx2('upgrade', 'powerup', { gain: 0.36, rate: jitter(0.12) });
        return;
      }
      if (type === 'end') {
        // App 负责主胜负音效；这里只做舞台闪屏/彩带
        if (evt.success) flash('255,214,120', 0.2);
        else flash('255,90,70', 0.2);
      }
    }

    /* =====================================================================
     * 输入（真实指针/触屏；键盘回车/空格产生的 click 也走同一入口）
     * ===================================================================== */
    function sendInput(payload) {
      if (!net) return;
      try {
        net.sendInput(payload);
      } catch {
        /* ignore */
      }
    }

    function localActSfx(order, action) {
      if (action === 'chop') sfx2('chop', 'hit', { gain: 0.5, rate: jitter(0.18), pan });
      else if (action === 'plate') sfx('whoosh', { gain: 0.28, rate: 1.2, pan });
      else if (action === 'serve') sfx2('serve', 'powerup', { gain: 0.4, rate: jitter(0.12), pan });
      else if (action === 'cook') sfx2('sizzle', 'whoosh', { gain: order.doing ? 0.4 : 0.5, rate: order.doing ? 1.12 : 0.92, pan: 0 });
      else if (action === 'season') sfx('ui-tick', { gain: 0.3, rate: 1.25, pan });
      else if (action === 'duo') sfx('ui-ready', { gain: 0.3, rate: 1.12, pan });
    }

    function trigger(target) {
      if (S.destroyed || !target || !target.closest) return false;
      const sn = S.snap;
      if (!sn) return false;
      // 收工升级卡
      if (target.dataset && target.dataset.offerId) {
        if (sn.phase !== 'intermission' || !sn.intermission) return false;
        if (sn.intermission.picks && sn.intermission.picks[mySlot] != null) return false;
        const offer = (sn.intermission.offers || []).find((o) => o.id === target.dataset.offerId);
        if (!offer || offer.atMax) return false;
        sfx('ui-click', { gain: 0.45, rate: 1.05 });
        sendInput({ type: 'upgrade', id: offer.id });
        return true;
      }
      const action = target.dataset && target.dataset.act;
      if (!action) return false;
      if (sn.phase !== 'playing' || sn.over) return false;
      const oid = Number(target.dataset.oid);
      const order = (sn.orders || []).find((o) => o.id === oid);
      if (!order) return false;
      const st = order.steps && order.steps[order.cur];
      if (!st || st.a !== action) return false;
      if (action === 'cook' && mySlot !== 1) return false;
      const payload = { type: 'act', orderId: oid, action };
      if (target.dataset.opt != null) payload.opt = Number(target.dataset.opt);
      localActSfx(order, action);
      // 本地小反馈（点按火花）
      if (!S.reduceMotion) {
        const r = target.getBoundingClientRect();
        const rr = root.getBoundingClientRect();
        const cx = r.left - rr.left + r.width / 2;
        const cy = r.top - rr.top + r.height / 2;
        const colors = action === 'cook' ? [COLORS.amber, COLORS.coral] : action === 'chop' ? [COLORS.cream, COLORS.cyan] : action === 'duo' ? [COLORS.purple, COLORS.gold] : [COLORS.gold, COLORS.cream];
        sparks(cx, cy, 3, colors, 70, 2, -20);
      }
      sendInput(payload);
      return true;
    }

    function onPointerDown(e) {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      const t = e.target && e.target.closest ? e.target.closest('[data-act],[data-offer-id]') : null;
      if (!t || !root.contains(t)) return;
      if (t.disabled) return;
      // 阻止随后的兼容鼠标事件/双触发；触屏按钮立即响应
      if (e.cancelable) e.preventDefault();
      trigger(t);
    }

    function onClickKeyboard(e) {
      // 仅处理键盘触发的 click（detail === 0），鼠标/触屏已由 pointerdown 处理
      if (e.detail !== 0) return;
      const t = e.target && e.target.closest ? e.target.closest('[data-act],[data-offer-id]') : null;
      if (!t || t.disabled) return;
      trigger(t);
    }

    root.addEventListener('pointerdown', onPointerDown, { passive: false });
    root.addEventListener('click', onClickKeyboard);

    /* =====================================================================
     * 尺寸 / 布局
     * ===================================================================== */
    function resize() {
      const r = root.getBoundingClientRect();
      const w = Math.max(1, Math.round(r.width || stage.clientWidth || window.innerWidth || 1280));
      const h = Math.max(1, Math.round(r.height || stage.clientHeight || window.innerHeight || 720));
      const dpr = clamp(window.devicePixelRatio || 1, 1, 2);
      S.w = w;
      S.h = h;
      S.dpr = dpr;
      for (const cv of [refs.bg, refs.fx]) {
        if (!cv) continue;
        const pw = Math.round(w * dpr);
        const ph = Math.round(h * dpr);
        if (cv.width !== pw || cv.height !== ph) {
          cv.width = pw;
          cv.height = ph;
        }
      }
      if (bg) bg.setTransform(dpr, 0, 0, dpr, 0, 0);
      if (fx) fx.setTransform(dpr, 0, 0, dpr, 0, 0);
      toggle(root, 'is-narrow', w < 760);
      toggle(root, 'is-mobile', w < 520);
    }

    let ro = null;
    try {
      if (typeof ResizeObserver === 'function') {
        ro = new ResizeObserver(() => resize());
        ro.observe(root);
      }
    } catch {
      ro = null;
    }
    window.addEventListener('resize', resize);

    function onMqChange() {
      S.reduceMotion = !!(mq && mq.matches);
      if (S.reduceMotion) S.particles.length = 0;
    }
    if (mq) {
      if (typeof mq.addEventListener === 'function') mq.addEventListener('change', onMqChange);
      else if (typeof mq.addListener === 'function') mq.addListener(onMqChange);
    }

    /* =====================================================================
     * 主循环
     * ===================================================================== */
    function render(now, dt) {
      // 场景
      const shakeX = S.shake > 0.05 && !S.reduceMotion ? Math.sin(now * 0.09) * S.shake : 0;
      const shakeY = S.shake > 0.05 && !S.reduceMotion ? Math.cos(now * 0.075) * S.shake * 0.7 : 0;
      if (bg) {
        bg.save();
        if (shakeX || shakeY) bg.translate(shakeX, shakeY);
        drawScene(now);
        bg.restore();
      }
      if (fx) {
        fx.save();
        if (shakeX || shakeY) fx.translate(shakeX, shakeY);
        drawFx(dt);
        fx.restore();
      }
      tickHudDynamic(now);
      tickTicketsDynamic(now);
      drawOverlayFx(dt);
    }

    function frame(ts) {
      if (S.destroyed) return;
      S.raf = requestAnimationFrame(frame);
      const now = typeof ts === 'number' ? ts : nowPerf();
      const last = S.lastFrame || now;
      const dt = clamp((now - last) / 1000, 0, 0.05);
      S.lastFrame = now;
      try {
        render(nowPerf(), dt);
      } catch (err) {
        // 表现层出错绝不能变成 console.error 风暴；只警告一次
        if (!S.warnedRender) {
          S.warnedRender = true;
          console.warn('[night-kitchen] render warn:', err && err.message ? err.message : err);
        }
      }
    }

    resize();
    S.raf = requestAnimationFrame(frame);

    /* ------------------------------ 只读测试钩子 ------------------------------ */
    const hook = {
      getState() {
        const sn = S.snap;
        if (!sn) return { hasState: false, mySlot, role: roleMe.name, phase: 'boot' };
        return {
          ...sn,
          hasState: S.hasState,
          mySlot,
          role: roleMe.name,
          roleShort: roleMe.short,
          playerName: names[mySlot],
          otherName: names[otherSlot],
          ui: { over: S.over, interOpen: S.interOpen, cards: S.cards.size },
        };
      },
      mySlot,
    };
    try {
      window.__nightKitchen = hook;
    } catch {
      /* ignore */
    }

    /* ------------------------------ 清理 ------------------------------ */
    function destroy() {
      if (S.destroyed) return;
      S.destroyed = true;
      try {
        cancelAnimationFrame(S.raf);
      } catch {
        /* ignore */
      }
      for (const tm of S.timers) clearTimeout(tm);
      S.timers.length = 0;
      root.removeEventListener('pointerdown', onPointerDown);
      root.removeEventListener('click', onClickKeyboard);
      window.removeEventListener('resize', resize);
      if (ro) {
        try {
          ro.disconnect();
        } catch {
          /* ignore */
        }
      }
      if (mq) {
        try {
          if (typeof mq.removeEventListener === 'function') mq.removeEventListener('change', onMqChange);
          else if (typeof mq.removeListener === 'function') mq.removeListener(onMqChange);
        } catch {
          /* ignore */
        }
      }
      try {
        if (window.__nightKitchen === hook) delete window.__nightKitchen;
      } catch {
        /* ignore */
      }
      S.particles.length = 0;
      S.cards.clear();
      try {
        root.remove();
      } catch {
        /* ignore */
      }
    }

    // 首帧前的静态占位：背景即开始绘制（预卷层会盖住，但第一帧不空）
    return {
      onState(snapshot) {
        try {
          handleState(snapshot);
        } catch (err) {
          console.warn('[night-kitchen] state warn:', err && err.message ? err.message : err);
        }
      },
      onEvent(evt) {
        try {
          handleEvent(evt);
        } catch (err) {
          console.warn('[night-kitchen] event warn:', err && err.message ? err.message : err);
        }
      },
      onOver(result) {
        try {
          handleOver(result);
        } catch (err) {
          console.warn('[night-kitchen] over warn:', err && err.message ? err.message : err);
        }
      },
      destroy,
    };

    /* =====================================================================
     * 根 DOM 模板
     * ===================================================================== */
    function buildRootHtml() {
      return `
      <canvas class="nk__bg" aria-hidden="true"></canvas>
      <div class="nk__blackout" aria-hidden="true">
        <div class="nk__blackout-in">
          <span class="nk__blackout-ico">🕯️</span>
          <b>停电了！动作暂停</b>
          <i class="js-blackout-left">7.0s</i>
        </div>
      </div>
      <header class="nk-hud">
        <div class="nk-hud__row nk-hud__row--top">
          <div class="nk-hud__night">
            <span class="nk-hud__night-tag">第 <b class="js-night-no">1</b><i>/3</i> 晚</span>
            <span class="nk-hud__night-name js-night-name">暖场宵夜</span>
          </div>
          <div class="nk-hud__right">
            <div class="nk-hud__rep">
              <span class="nk-hud__rep-lbl">口碑</span>
              <span class="js-hearts nk-hud__hearts"></span>
            </div>
            <div class="js-combo nk-hud__combo">
              <span class="nk-hud__combo-x">×<b class="js-combo-n">0</b></span>
              <span class="nk-hud__combo-lbl">连击 <em class="js-combo-mult">×1</em></span>
            </div>
          </div>
        </div>
        <div class="nk-hud__row nk-hud__row--main">
          <div class="nk-hud__timer">
            <div class="nk-hud__timer-top">
              <span class="nk-hud__timer-lbl">打烊倒计时</span>
              <strong class="js-timer nk-hud__timer-num">01:30</strong>
            </div>
            <div class="nk-hud__timer-track"><i class="js-timer-fill"></i></div>
          </div>
          <div class="nk-hud__rev">
            <div class="nk-hud__rev-row">
              <span class="nk-hud__rev-lbl">本晚营业额</span>
              <span class="nk-hud__rev-num"><b class="js-rev-num">¥0</b><i>/</i><span class="js-goal">¥450</span></span>
            </div>
            <div class="nk-hud__rev-track"><i class="js-rev-fill"></i></div>
            <div class="nk-hud__rev-sub">
              <span class="js-total">累计 ¥0</span>
              <span class="js-lastcall nk-hud__lastcall" hidden>打烊前停单中</span>
            </div>
          </div>
        </div>
      </header>
      <div class="nk-event" hidden role="status" aria-live="polite">
        <span class="nk-event__ico js-event-ico" aria-hidden="true">📢</span>
        <span class="nk-event__txt"><b class="js-event-title"></b><em class="js-event-sub"></em></span>
      </div>
      <main class="nk-tickets" aria-label="订单队列"></main>
      <footer class="nk-foot">
        <div class="nk-role nk-role--me" title="你的拿手步骤">
          <span class="nk-role__tag">你</span>
          <b class="js-my-role">${escapeHtml(roleMe.name)}</b>
          <span class="nk-role__fast js-my-fast">${escapeHtml(roleMe.fastTxt)}</span>
        </div>
        <div class="nk-foot__hint">只有掌勺能碰火 · 合勺要两人 · 跨界慢一半</div>
        <div class="nk-role nk-role--other" title="搭档的拿手步骤">
          <span class="nk-role__tag">搭档</span>
          <b class="js-other-role">${escapeHtml(roleOther.name)}</b>
          <span class="nk-role__fast js-other-fast">${escapeHtml(roleOther.fastTxt)}</span>
        </div>
      </footer>
      <canvas class="nk__fx" aria-hidden="true"></canvas>
      <div class="nk__flash" aria-hidden="true"></div>
      <section class="nk-inter" hidden aria-label="收工升级">
        <div class="nk-inter__panel">
          <span class="nk-inter__shine" aria-hidden="true"></span>
          <header class="nk-inter__head">
            <div>
              <span class="nk-inter__kicker">SHIFT CLEAR · 收工</span>
              <h2 class="js-inter-title">第 1 晚 · 收工！</h2>
            </div>
            <div class="nk-inter__clock">
              <span>距离下一晚开市</span>
              <b class="js-inter-clock">0:14</b>
            </div>
          </header>
          <p class="nk-inter__stats js-inter-stats"></p>
          <p class="nk-inter__lead">用今晚赚到的营业额添置升级 —— <b>两人各选一张，都生效</b>；选同一张可连升两级（不超过上限）。</p>
          <div class="nk-inter__cards js-inter-cards"></div>
          <footer class="nk-inter__foot">
            <span class="nk-inter__picks js-inter-picks"></span>
            <span class="nk-inter__hint js-inter-hint">选出你今晚想添置的升级</span>
          </footer>
        </div>
      </section>
      <div class="nk-boot">
        <div class="nk-boot__sign">
          <span>深夜食堂</span>
          <b>NIGHT KITCHEN</b>
        </div>
        <p class="nk-boot__sub">后厨正在热锅…</p>
        <div class="nk-boot__pot" aria-hidden="true"><i></i><i></i><i></i></div>
      </div>
      <div class="nk-stamp" hidden aria-hidden="true">
        <b class="js-stamp">三晚全通</b>
        <span class="js-stamp-sub"></span>
      </div>`;
    }
  },
};
