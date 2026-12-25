// 双人电玩街 · 氛围背景
// 固定全屏 Canvas：深夜电玩街的霓虹雾、远处灯牌、摩天轮、透视街面、细雨与浮尘。
// 自初始化；不依赖 App；不拦截任何事件。尊重 prefers-reduced-motion，移动端降级，
// body[data-screen] 为 home/lobby 时缓缓呼吸，进入 game 时暂停绘制（避免抢游戏画面）。
(() => {
  const canvas = document.getElementById('ambient-canvas');
  if (!canvas || typeof canvas.getContext !== 'function') return;
  const ctx = canvas.getContext('2d', { alpha: true });
  if (!ctx) return;

  const TAU = Math.PI * 2;
  const C = {
    pink: '#ff5c8a',
    cyan: '#3ee6ff',
    lime: '#d7ff4f',
    purple: '#b07cff',
    amber: '#ffb547',
    cream: '#fff4e6',
    violet: '#6d3bd1',
  };
  const EN_FONT = 'Bahnschrift, "Arial Narrow", "Arial Black", sans-serif';
  const CN_FONT = '"Microsoft YaHei UI", "Microsoft YaHei", "PingFang SC", "Noto Sans SC", sans-serif';

  const mqReduce = window.matchMedia('(prefers-reduced-motion: reduce)');
  const mqCompact = window.matchMedia('(max-width: 760px), (pointer: coarse)');
  const isReduced = () => mqReduce.matches;
  const isCompact = () => mqCompact.matches;

  const SCREEN_ALPHA = { home: 1, lobby: 0.76, game: 0.28 };

  // ---------- helpers ----------
  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function hexRgb(hex) {
    const n = parseInt(hex.slice(1), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  function rgba(hex, a) {
    const [r, g, b] = hexRgb(hex);
    return `rgba(${r},${g},${b},${Math.max(0, Math.min(1, a)).toFixed(3)})`;
  }
  function roundRect(c, x, y, w, h, r) {
    const rr = Math.min(r, w / 2, h / 2);
    c.beginPath();
    c.moveTo(x + rr, y);
    c.lineTo(x + w - rr, y);
    c.arcTo(x + w, y, x + w, y + rr, rr);
    c.lineTo(x + w, y + h - rr);
    c.arcTo(x + w, y + h, x + w - rr, y + h, rr);
    c.lineTo(x + rr, y + h);
    c.arcTo(x, y + h, x, y + h - rr, rr);
    c.lineTo(x, y + rr);
    c.arcTo(x, y, x + rr, y, rr);
    c.closePath();
  }
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  // ---------- cached sprites ----------
  const sprites = new Map();
  function makeSprite(kind, color) {
    const key = kind + color;
    let sp = sprites.get(key);
    if (sp) return sp;
    const size = kind === 'glow' ? 256 : kind === 'bokeh' ? 128 : 48;
    const cv = document.createElement('canvas');
    cv.width = size;
    cv.height = size;
    const g = cv.getContext('2d');
    if (!g) return cv;
    const grad = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    if (kind === 'glow') {
      grad.addColorStop(0, rgba(color, 0.62));
      grad.addColorStop(0.42, rgba(color, 0.28));
      grad.addColorStop(0.78, rgba(color, 0.07));
      grad.addColorStop(1, rgba(color, 0));
    } else if (kind === 'bokeh') {
      grad.addColorStop(0, rgba(color, 0.42));
      grad.addColorStop(0.58, rgba(color, 0.3));
      grad.addColorStop(0.82, rgba(color, 0.12));
      grad.addColorStop(1, rgba(color, 0));
    } else {
      grad.addColorStop(0, rgba(color, 0.95));
      grad.addColorStop(0.35, rgba(color, 0.55));
      grad.addColorStop(1, rgba(color, 0));
    }
    g.fillStyle = grad;
    g.fillRect(0, 0, size, size);
    sprites.set(key, cv);
    return cv;
  }

  // ---------- state ----------
  let W = 0;
  let H = 0;
  let DPR = 1;
  let horizonY = 0;
  let skyline = null;
  let groundGrad = null;
  let gridGrad = null;
  let scene = null;

  let time = 0;
  let intensity = 1;
  let screen = 'home';
  let running = false;
  let rafId = 0;
  let lastTs = 0;

  function currentScreen() {
    const b = document.body && document.body.dataset ? document.body.dataset.screen : '';
    if (b === 'home' || b === 'lobby' || b === 'game') return b;
    const a = document.getElementById('app');
    const s = a && a.dataset ? a.dataset.screen : '';
    return s === 'lobby' || s === 'game' ? s : 'home';
  }

  // ---------- scene build ----------
  function buildScene() {
    W = Math.max(320, window.innerWidth || document.documentElement.clientWidth || 1280);
    H = Math.max(320, window.innerHeight || document.documentElement.clientHeight || 720);
    const compact = isCompact();
    DPR = Math.min(window.devicePixelRatio || 1, compact ? 1.25 : 1.5);

    canvas.width = Math.round(W * DPR);
    canvas.height = Math.round(H * DPR);
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    horizonY = Math.round(H * 0.8);
    const hs = clamp(H / 900, 0.72, 1.28);
    const rnd = mulberry32(0x51a7 + Math.round(W) * 7 + Math.round(H) * 13 + (compact ? 97 : 0));
    const minDim = Math.max(W, H);

    scene = {
      compact,
      glows: [],
      stars: [],
      rain: [],
      dust: [],
      bokeh: [],
      signs: [],
      flicker: [],
      wheel: null,
      wires: [],
    };

    // --- soft color fields ---
    const glowDefs = compact
      ? [
          { x: W * 0.14, y: H * 0.16, r: minDim * 0.62, c: C.pink, a: 0.3, ph: 0.4, sp: 0.1, amp: 16 },
          { x: W * 0.9, y: H * 0.2, r: minDim * 0.58, c: C.cyan, a: 0.22, ph: 1.9, sp: 0.08, amp: 14 },
          { x: W * 0.5, y: H * 0.6, r: minDim * 0.6, c: C.purple, a: 0.2, ph: 3.2, sp: 0.07, amp: 18 },
          { x: W * 0.32, y: H * 0.94, r: minDim * 0.5, c: C.amber, a: 0.12, ph: 4.1, sp: 0.09, amp: 12 },
        ]
      : [
          { x: W * 0.12, y: H * 0.16, r: minDim * 0.54, c: C.pink, a: 0.28, ph: 0.4, sp: 0.1, amp: 24 },
          { x: W * 0.88, y: H * 0.19, r: minDim * 0.48, c: C.cyan, a: 0.2, ph: 1.9, sp: 0.08, amp: 20 },
          { x: W * 0.47, y: H * 0.56, r: minDim * 0.52, c: C.purple, a: 0.22, ph: 3.2, sp: 0.07, amp: 26 },
          { x: W * 0.28, y: H * 0.94, r: minDim * 0.44, c: C.amber, a: 0.11, ph: 4.1, sp: 0.09, amp: 18 },
          { x: W * 0.8, y: H * 0.97, r: minDim * 0.38, c: C.pink, a: 0.1, ph: 5.3, sp: 0.08, amp: 16 },
        ];
    scene.glows = glowDefs;
    for (const g of glowDefs) makeSprite('glow', g.c);

    // --- stars ---
    const starCount = compact ? 34 : 86;
    const starPalette = [C.cream, C.cream, C.cyan, C.pink, C.amber];
    for (let i = 0; i < starCount; i++) {
      const c = starPalette[Math.floor(rnd() * starPalette.length)];
      scene.stars.push({
        x: rnd() * W,
        y: rnd() * horizonY * 0.86,
        s: rnd() < 0.82 ? 1 : 1.8,
        a: 0.22 + rnd() * 0.5,
        c,
        ph: rnd() * TAU,
        sp: 0.5 + rnd() * 1.1,
      });
    }

    // --- rain streaks ---
    const rainCount = compact ? 22 : 62;
    for (let i = 0; i < rainCount; i++) {
      const c = rnd() < 0.72 ? C.cream : C.cyan;
      const len = 9 + rnd() * 20;
      scene.rain.push({
        x: rnd() * (W + 200) - 100,
        y: rnd() * H,
        len,
        spd: 110 + rnd() * 130,
        slant: 0.22 + rnd() * 0.22,
        w: 0.7 + rnd() * 0.9,
        a: 0.05 + rnd() * 0.11,
        css: c,
      });
    }

    // --- drifting dust / embers ---
    const dustCount = compact ? 14 : 36;
    const dustPalette = [C.cream, C.pink, C.cyan, C.amber, C.pink];
    for (let i = 0; i < dustCount; i++) {
      const c = dustPalette[Math.floor(rnd() * dustPalette.length)];
      scene.dust.push({
        x: rnd() * W,
        y: rnd() * H,
        r: 1.1 + rnd() * 2.2,
        vx: -6 + rnd() * 12,
        vy: -5 - rnd() * 12,
        a: 0.22 + rnd() * 0.45,
        ph: rnd() * TAU,
        c,
      });
      makeSprite('dot', c);
    }

    // --- soft bokeh ---
    const bokehCount = compact ? 3 : 7;
    const bokehPalette = [C.pink, C.cyan, C.amber, C.purple, C.pink, C.cyan];
    for (let i = 0; i < bokehCount; i++) {
      const c = bokehPalette[i % bokehPalette.length];
      scene.bokeh.push({
        x: rnd() * W,
        y: H * (0.35 + rnd() * 0.6),
        r: (compact ? 34 : 46) + rnd() * (compact ? 46 : 92),
        vx: -5 + rnd() * 10,
        vy: -3 - rnd() * 5,
        a: 0.06 + rnd() * 0.08,
        ph: rnd() * TAU,
        c,
      });
      makeSprite('bokeh', c);
    }

    // --- far silhouette wires ---
    if (!compact) {
      scene.wires = [
        { y0: horizonY - 214 * hs, cy: horizonY - 150 * hs, y1: horizonY - 188 * hs },
        { y0: horizonY - 178 * hs, cy: horizonY - 118 * hs, y1: horizonY - 154 * hs },
      ];
    }

    // --- ferris wheel ---
    if (!compact) {
      scene.wheel = {
        x: W * 0.845,
        y: horizonY - 116 * hs,
        r: clamp(Math.min(W, H) * 0.095, 70, 108),
        spokes: 12,
      };
    }

    // --- skyline (cached offscreen) ---
    const off = document.createElement('canvas');
    off.width = Math.round(W * DPR);
    off.height = Math.round(H * DPR);
    const o = off.getContext('2d');
    if (o) {
      o.setTransform(DPR, 0, 0, DPR, 0, 0);
      o.lineCap = 'round';
      const rows = [
        { base: horizonY + 2, color: '#100a1e', minH: 24, maxH: 66, minW: 30, maxW: 82, maxStep: 58 },
        { base: horizonY + 8, color: '#080510', minH: 38, maxH: 106, minW: 38, maxW: 104, maxStep: 82 },
      ];
      const winColors = [C.amber, C.amber, C.cream, C.pink, C.cyan];
      for (let r = 0; r < rows.length; r++) {
        const row = rows[r];
        let x = -12 - rnd() * 20;
        while (x < W + 16) {
          const bw = clamp(row.minW + rnd() * (row.maxW - row.minW), 22, 140);
          const bh = row.minH + rnd() * (row.maxH - row.minH);
          const top = horizonY - bh;
          o.fillStyle = row.color;
          o.fillRect(x, top, bw, bh + 10);

          // roof details
          if (rnd() < 0.28) {
            const ax = x + bw * (0.25 + rnd() * 0.5);
            o.strokeStyle = row.color;
            o.lineWidth = 1.6;
            o.beginPath();
            o.moveTo(ax, top);
            o.lineTo(ax, top - 10 - rnd() * 16);
            o.stroke();
            o.beginPath();
            o.moveTo(ax - 4, top - 5);
            o.lineTo(ax + 4, top - 5);
            o.stroke();
          }
          if (rnd() < 0.14) {
            const tx = x + 8 + rnd() * Math.max(1, bw - 26);
            const th = 10 + rnd() * 6;
            o.fillStyle = row.color;
            o.fillRect(tx, top - th, 14, th);
            o.beginPath();
            o.moveTo(tx + 1, top);
            o.lineTo(tx + 12, top);
            o.moveTo(tx + 3, top + 7);
            o.lineTo(tx + 3, top);
            o.moveTo(tx + 11, top + 7);
            o.lineTo(tx + 11, top);
            o.strokeStyle = row.color;
            o.lineWidth = 1.4;
            o.stroke();
          }

          // windows
          const cols = Math.max(1, Math.floor((bw - 8) / 11));
          const wrows = Math.max(1, Math.floor((bh - 8) / 14));
          const padX = (bw - cols * 11 + 5) / 2;
          for (let cxi = 0; cxi < cols; cxi++) {
            for (let ryi = 0; ryi < wrows; ryi++) {
              if (rnd() > 0.48) continue;
              const wx = Math.round(x + padX + cxi * 11);
              const wy = Math.round(top + 8 + ryi * 14);
              const col = winColors[Math.floor(rnd() * winColors.length)];
              const base = 0.28 + rnd() * 0.52;
              const ww = compact ? 3 : 4;
              const wh = compact ? 4 : 6;
              if (rnd() < 0.14) {
                scene.flicker.push({ x: wx, y: wy, w: ww, h: wh, css: col, base, ph: rnd() * TAU, sp: 1.2 + rnd() * 2.2 });
              } else {
                o.globalAlpha = base;
                o.fillStyle = col;
                o.fillRect(wx, wy, ww, wh);
              }
            }
          }
          o.globalAlpha = 1;
          x += bw + 2 + rnd() * 14;
        }
      }
    }
    skyline = off;

    // --- neon signs ---
    const signDefs = compact
      ? [
          { rx: 0.1, off: 112, text: '电玩街', vertical: true, size: 13, c: C.pink, cn: true },
          { rx: 0.72, off: 108, text: '2P', round: true, size: 24, c: C.cyan },
          { rx: 0.93, off: 84, text: 'OPEN', vertical: true, size: 10, c: C.amber },
        ]
      : [
          { rx: 0.07, off: 152, text: '电玩街', vertical: true, size: 17, c: C.pink, cn: true },
          { rx: 0.168, off: 104, text: 'ARCADE', vertical: false, size: 13, c: C.amber },
          { rx: 0.3, off: 86, text: 'BAR', vertical: true, size: 11, c: C.lime },
          { rx: 0.675, off: 146, text: '2P', round: true, size: 34, c: C.cyan },
          { rx: 0.932, off: 122, text: 'PLAY', vertical: true, size: 13, c: C.lime },
        ];
    for (const d of signDefs) {
      const sx = d.rx * W;
      const sy = horizonY - d.off * hs;
      const size = d.size * Math.min(1.15, hs);
      ctx.font = `900 ${size}px ${d.cn || d.vertical ? CN_FONT : EN_FONT}`;
      let bw = size + 18;
      let bh = size + 14;
      if (d.round) {
        bw = size * 2.16 + 14;
        bh = bw;
      } else if (d.vertical) {
        const chars = Array.from(d.text);
        bw = size + 16;
        bh = chars.length * size * 1.2 + 14;
      } else {
        ctx.font = `900 ${size}px ${EN_FONT}`;
        bw = Math.max(28, ctx.measureText(d.text).width + 22) ;
        bh = size + 14;
      }
      scene.signs.push({
        x: clamp(sx, bw / 2 + 6, W - bw / 2 - 6),
        y: clamp(sy, 24 + bh / 2, horizonY - bh / 2 - 2),
        text: d.text,
        vertical: !!d.vertical,
        round: !!d.round,
        cn: !!d.cn,
        size,
        color: d.c,
        bw,
        bh,
        phase: rnd() * TAU,
      });
    }

    // --- gradients ---
    groundGrad = ctx.createLinearGradient(0, horizonY, 0, H);
    groundGrad.addColorStop(0, 'rgba(12,7,22,0.34)');
    groundGrad.addColorStop(0.32, 'rgba(7,4,14,0.62)');
    groundGrad.addColorStop(1, 'rgba(3,2,7,0.92)');

    gridGrad = ctx.createLinearGradient(0, 0, W, 0);
    gridGrad.addColorStop(0, rgba(C.pink, 0.42));
    gridGrad.addColorStop(0.45, rgba(C.purple, 0.26));
    gridGrad.addColorStop(0.55, rgba(C.purple, 0.26));
    gridGrad.addColorStop(1, rgba(C.cyan, 0.42));
  }

  // ---------- drawing ----------
  function drawWheel(k, tm) {
    const w = scene && scene.wheel;
    if (!w) return;
    const rot = tm * 0.14;
    ctx.save();
    ctx.translate(w.x, w.y);
    ctx.globalAlpha = clamp(k, 0, 1) * 0.72;
    // legs
    ctx.strokeStyle = 'rgba(40,22,74,0.9)';
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(-w.r * 0.5, w.r * 1.15);
    ctx.moveTo(0, 0);
    ctx.lineTo(w.r * 0.5, w.r * 1.15);
    ctx.stroke();
    // rims
    ctx.strokeStyle = rgba(C.pink, 0.55);
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(0, 0, w.r, 0, TAU);
    ctx.stroke();
    ctx.strokeStyle = rgba(C.purple, 0.6);
    ctx.lineWidth = 1.3;
    ctx.beginPath();
    ctx.arc(0, 0, w.r * 0.78, 0, TAU);
    ctx.stroke();
    // spokes + cabins
    for (let i = 0; i < w.spokes; i++) {
      const a = rot + (i / w.spokes) * TAU;
      const cx = Math.cos(a) * w.r;
      const cy = Math.sin(a) * w.r;
      ctx.strokeStyle = rgba(C.purple, 0.34);
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(cx, cy);
      ctx.stroke();
      const lit = i % 3 === 0;
      ctx.fillStyle = lit ? rgba(C.amber, 0.9) : rgba(C.pink, 0.6);
      ctx.beginPath();
      ctx.arc(cx, cy, lit ? 3.2 : 2.4, 0, TAU);
      ctx.fill();
    }
    // hub
    ctx.fillStyle = rgba(C.cream, 0.75);
    ctx.beginPath();
    ctx.arc(0, 0, 3.4, 0, TAU);
    ctx.fill();
    ctx.restore();
  }

  function drawWires(k) {
    if (!scene || !scene.wires.length) return;
    ctx.save();
    ctx.globalAlpha = clamp(k, 0, 1) * 0.8;
    ctx.strokeStyle = 'rgba(4,2,8,0.9)';
    ctx.lineWidth = 1.5;
    for (const w of scene.wires) {
      ctx.beginPath();
      ctx.moveTo(-30, w.y0);
      ctx.quadraticCurveTo(W * 0.32, w.cy, W * 0.52, w.y1);
      ctx.quadraticCurveTo(W * 0.76, w.cy - 34, W + 30, w.y0 + 16);
      ctx.stroke();
    }
    ctx.restore();
  }

  function drawSigns(k, tm) {
    if (!scene) return;
    for (const s of scene.signs) {
      let a = 0.78;
      if (!isReduced()) {
        a = 0.72 + 0.16 * Math.sin(tm * 1.35 + s.phase);
        const flick = Math.sin(tm * 0.81 + s.phase * 2.3);
        if (flick > 0.985) a *= 0.24;
      }
      const alpha = clamp(a * k, 0.04, 1);
      ctx.save();
      ctx.translate(s.x, s.y);
      ctx.globalAlpha = alpha;
      if (s.round) {
        const r = s.bw / 2;
        ctx.fillStyle = 'rgba(7,4,14,0.92)';
        ctx.beginPath();
        ctx.arc(0, 0, r, 0, TAU);
        ctx.fill();
        ctx.strokeStyle = s.color;
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.arc(0, 0, r, 0, TAU);
        ctx.stroke();
        ctx.strokeStyle = rgba(s.color, 0.42);
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(0, 0, r - 6, 0, TAU);
        ctx.stroke();
        ctx.shadowColor = s.color;
        ctx.shadowBlur = 15;
        ctx.fillStyle = s.color;
        ctx.font = `900 ${s.size}px ${EN_FONT}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(s.text, 0, s.size * 0.06);
      } else {
        ctx.fillStyle = 'rgba(8,4,16,0.9)';
        roundRect(ctx, -s.bw / 2, -s.bh / 2, s.bw, s.bh, 4);
        ctx.fill();
        ctx.strokeStyle = rgba(s.color, 0.55);
        ctx.lineWidth = 1.3;
        roundRect(ctx, -s.bw / 2, -s.bh / 2, s.bw, s.bh, 4);
        ctx.stroke();
        ctx.shadowColor = s.color;
        ctx.shadowBlur = 12;
        ctx.fillStyle = s.color;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        if (s.vertical) {
          const chars = Array.from(s.text);
          ctx.font = `900 ${s.size}px ${s.cn ? CN_FONT : EN_FONT}`;
          const gap = s.size * 1.2;
          const top = (-gap * (chars.length - 1)) / 2;
          for (let i = 0; i < chars.length; i++) ctx.fillText(chars[i], 0, top + i * gap);
        } else {
          ctx.font = `900 ${s.size}px ${EN_FONT}`;
          ctx.fillText(s.text, 0, 1);
        }
      }
      ctx.restore();
    }
  }

  function drawGround(k, tm) {
    // ground veil
    ctx.save();
    ctx.globalAlpha = clamp(k, 0, 1);
    ctx.fillStyle = groundGrad;
    ctx.fillRect(0, horizonY, W, H - horizonY);

    // wet horizon glow
    ctx.globalCompositeOperation = 'lighter';
    const gl1 = makeSprite('glow', C.pink);
    const gl2 = makeSprite('glow', C.cyan);
    const gr = Math.max(260, W * 0.34);
    ctx.globalAlpha = 0.2 * k;
    ctx.drawImage(gl1, W * 0.08 - gr, horizonY - gr * 0.42, gr * 2, gr * 0.84);
    ctx.drawImage(gl2, W * 0.92 - gr, horizonY - gr * 0.42, gr * 2, gr * 0.84);

    // perspective grid
    ctx.globalAlpha = clamp(k, 0, 1);
    ctx.strokeStyle = gridGrad;
    ctx.lineWidth = 1;
    const vx = W * 0.5;
    for (let i = -9; i <= 9; i++) {
      ctx.beginPath();
      ctx.moveTo(vx, horizonY);
      ctx.lineTo(vx + i * W * 0.078, H + 6);
      ctx.stroke();
    }
    const rowsN = 9;
    for (let j = 0; j < rowsN; j++) {
      const t = Math.pow((j + 1) / rowsN, 2.05);
      const y = horizonY + (H - horizonY) * t;
      ctx.globalAlpha = clamp(k * (0.28 + 0.72 * t), 0, 1);
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(W, y);
      ctx.stroke();
    }
    // horizon line
    ctx.globalAlpha = clamp(k * 0.85, 0, 1);
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(0, horizonY);
    ctx.lineTo(W, horizonY);
    ctx.stroke();
    ctx.restore();
  }

  function drawFrame(tm) {
    if (!scene || !W || !H) return;
    const k = clamp(intensity, 0, 1);
    const tAnim = isReduced() ? 0 : tm;

    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
    ctx.clearRect(0, 0, W, H);

    // 1) big soft color fields
    ctx.globalCompositeOperation = 'lighter';
    for (const g of scene.glows) {
      const sp = makeSprite('glow', g.c);
      const x = g.x + Math.sin(tAnim * g.sp + g.ph) * g.amp;
      const y = g.y + Math.cos(tAnim * g.sp * 0.8 + g.ph * 1.7) * g.amp * 0.6;
      ctx.globalAlpha = g.a * k;
      ctx.drawImage(sp, x - g.r, y - g.r, g.r * 2, g.r * 2);
    }

    // 2) stars
    ctx.globalCompositeOperation = 'lighter';
    for (const s of scene.stars) {
      const tw = 0.55 + 0.45 * Math.sin(tAnim * s.sp + s.ph);
      ctx.globalAlpha = clamp(s.a * k * (0.35 + 0.65 * tw), 0, 1);
      ctx.fillStyle = s.c;
      ctx.fillRect(s.x, s.y, s.s, s.s);
    }
    ctx.globalCompositeOperation = 'source-over';

    // 3) far layer
    drawWires(k);
    drawWheel(k, tAnim);

    // 4) skyline
    if (skyline) {
      ctx.globalAlpha = clamp(k * 1.05, 0, 1);
      ctx.drawImage(skyline, 0, 0, W, H);
    }
    ctx.globalAlpha = 1;

    // 5) signs
    drawSigns(k, tAnim);

    // 6) flickering windows
    for (const w of scene.flicker) {
      const a = w.base * (0.55 + 0.45 * Math.sin(tAnim * w.sp + w.ph));
      ctx.globalAlpha = clamp(a * k, 0, 1);
      ctx.fillStyle = w.css;
      ctx.fillRect(w.x, w.y, w.w, w.h);
    }
    ctx.globalAlpha = 1;

    // 7) ground + grid
    drawGround(k, tAnim);

    // 8) rain
    ctx.save();
    for (const d of scene.rain) {
      ctx.globalAlpha = clamp(d.a * k, 0, 1);
      ctx.strokeStyle = d.css;
      ctx.lineWidth = d.w;
      ctx.beginPath();
      ctx.moveTo(d.x, d.y);
      ctx.lineTo(d.x - d.len * d.slant, d.y + d.len);
      ctx.stroke();
    }
    ctx.restore();

    // 9) dust
    ctx.globalCompositeOperation = 'lighter';
    for (const d of scene.dust) {
      const sp = makeSprite('dot', d.c);
      const tw = 0.6 + 0.4 * Math.sin(tAnim * 1.7 + d.ph);
      ctx.globalAlpha = clamp(d.a * k * tw, 0, 1);
      const r = d.r * 4;
      ctx.drawImage(sp, d.x - r, d.y - r, r * 2, r * 2);
    }

    // 10) bokeh
    for (const b of scene.bokeh) {
      const sp = makeSprite('bokeh', b.c);
      const pulse = 0.82 + 0.18 * Math.sin(tAnim * 0.35 + b.ph);
      ctx.globalAlpha = clamp(b.a * k * pulse, 0, 1);
      ctx.drawImage(sp, b.x - b.r, b.y - b.r, b.r * 2, b.r * 2);
    }
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1;
  }

  // ---------- animation ----------
  function updateParticles(dt) {
    if (!scene) return;
    for (const d of scene.rain) {
      d.x -= d.spd * d.slant * dt;
      d.y += d.spd * dt;
      if (d.y - d.len > H || d.x < -120) {
        d.y = -d.len - Math.random() * 60;
        d.x = W * 0.2 + Math.random() * (W * 0.95);
      }
    }
    for (const d of scene.dust) {
      d.x += (d.vx + Math.sin(time * 0.55 + d.ph) * 7) * dt;
      d.y += d.vy * dt;
      if (d.y < -24) {
        d.y = H + 20;
        d.x = Math.random() * W;
      }
      if (d.x < -24) d.x = W + 20;
      if (d.x > W + 24) d.x = -20;
    }
    for (const b of scene.bokeh) {
      b.x += b.vx * dt;
      b.y += b.vy * dt;
      if (b.x < -b.r) b.x = W + b.r;
      if (b.x > W + b.r) b.x = -b.r;
      if (b.y < -b.r) b.y = H + b.r;
      if (b.y > H + b.r) b.y = -b.r;
    }
  }

  function tick(now) {
    if (!running) return;
    rafId = requestAnimationFrame(tick);
    let dt = (now - lastTs) / 1000;
    lastTs = now;
    if (!(dt > 0)) dt = 0.016;
    if (dt > 0.05) dt = 0.05;
    const target = SCREEN_ALPHA[screen] ?? 1;
    intensity += (target - intensity) * Math.min(1, dt * 3.2);
    const speed = screen === 'lobby' ? 0.72 : 1;
    time += dt * speed;
    updateParticles(dt * speed);
    drawFrame(time);
  }

  function startLoop() {
    if (running || isReduced() || isGameScreen() || document.hidden) return;
    running = true;
    lastTs = performance.now();
    rafId = requestAnimationFrame(tick);
  }
  function stopLoop() {
    running = false;
    cancelAnimationFrame(rafId);
  }
  function isGameScreen() {
    return screen === 'game';
  }

  function applyScreen(next) {
    const n = next === 'lobby' || next === 'game' ? next : 'home';
    if (n === screen) return;
    screen = n;
    if (isReduced()) {
      intensity = SCREEN_ALPHA[screen] ?? 1;
      drawFrame(0);
      return;
    }
    if (screen === 'game') {
      // 进入对局：暂停背景动画，避免和游戏渲染抢帧
      stopLoop();
    } else {
      startLoop();
    }
  }

  // ---------- lifecycle ----------
  buildScene();
  screen = currentScreen();
  intensity = SCREEN_ALPHA[screen] ?? 1;

  if (isReduced()) {
    drawFrame(0);
  } else if (screen !== 'game') {
    startLoop();
  } else {
    drawFrame(0);
  }

  // screen changes (App writes body[data-screen] / #app[data-screen])
  const mo = new MutationObserver(() => {
    const s = currentScreen();
    if (s !== screen) applyScreen(s);
  });
  try {
    mo.observe(document.body, { attributes: true, attributeFilter: ['data-screen'] });
    const appEl = document.getElementById('app');
    if (appEl) mo.observe(appEl, { attributes: true, attributeFilter: ['data-screen'] });
  } catch (_) {
    /* 观察失败不影响静态背景 */
  }

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      stopLoop();
    } else if (isReduced()) {
      drawFrame(0);
    } else if (!isGameScreen()) {
      startLoop();
    }
  });

  let resizeTimer = 0;
  function onResize() {
    clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(() => {
      const wasRunning = running;
      buildScene();
      if (isReduced() || isGameScreen()) {
        drawFrame(isReduced() ? 0 : time);
      } else if (wasRunning) {
        // next frame redraws with new geometry
        lastTs = performance.now();
      } else {
        startLoop();
      }
    }, 140);
  }
  window.addEventListener('resize', onResize, { passive: true });
  window.addEventListener('orientationchange', onResize, { passive: true });

  const onMediaChange = () => {
    if (isReduced()) {
      stopLoop();
      buildScene();
      intensity = SCREEN_ALPHA[screen] ?? 1;
      drawFrame(0);
    } else {
      buildScene();
      if (isGameScreen()) {
        drawFrame(time);
      } else {
        startLoop();
      }
    }
  };
  if (typeof mqReduce.addEventListener === 'function') mqReduce.addEventListener('change', onMediaChange);
  if (typeof mqCompact.addEventListener === 'function') mqCompact.addEventListener('change', onMediaChange);

  window.addEventListener('pagehide', stopLoop);
  window.addEventListener('pageshow', () => {
    if (!isReduced() && !isGameScreen() && !document.hidden) startLoop();
  });
})();
