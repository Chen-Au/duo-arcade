// 回声灯阵 ECHO GRID — 客户端渲染器（双人合作解谜）
// 只操作 ctx.stage 内部。所有判定 / 计时 / 线索以服务器快照为准：
//   · 公共快照：灯阵（25 格的颜色+图案编码）、两人位置、锁定状态、回合、剩余时间、已点亮砖。
//   · 私密线索：只通过本设备收到的 snapshot.clue 呈现（P1 看颜色，P2 看图案），绝不显示搭档的线索。
// 本地只做表现与输入队列（逐格移动的发送节流、键盘 / 触屏操作），不参与判定。
import { audio } from '../audio.js';

const GRID = 5;
const TILE_COUNT = GRID * GRID;
const ROUNDS = 5;
const TOTAL_MS = 180_000;
// 客户端移动发送间隔：比服务端 120ms 冷却略长，给网络抖动留余量，避免“按了没走”。
const SEND_GAP_MS = 160;
const MAX_QUEUED_MOVES = 4;

// 与 server/games/echo-grid.js 的 COLORS / PATTERNS 同序。
const COLORS = [
  { key: 'mint', name: '青绿', light: '#8dffe8', base: '#1fd9bc', dark: '#0a8b7f', glow: 'rgba(124,247,212,.6)' },
  { key: 'violet', name: '电紫', light: '#d9c4ff', base: '#9c66ff', dark: '#5324b6', glow: 'rgba(179,136,255,.6)' },
  { key: 'coral', name: '珊瑚', light: '#ffb6c8', base: '#ff5c8a', dark: '#bb2154', glow: 'rgba(255,92,138,.55)' },
  { key: 'amber', name: '琥珀', light: '#ffe1a4', base: '#ffb547', dark: '#bd6f0c', glow: 'rgba(255,181,71,.55)' },
  { key: 'azure', name: '冰蓝', light: '#b5dcff', base: '#3f8cff', dark: '#1a48ba', glow: 'rgba(63,140,255,.55)' },
];

const PATTERNS = [
  { key: 'ring', name: '圆环' },
  { key: 'triangle', name: '三角' },
  { key: 'diamond', name: '菱形' },
  { key: 'star', name: '星芒' },
  { key: 'hex', name: '六边' },
];

// 每个图案只写一个描边形状；用「深色粗描边 + 奶油白细描边」叠两次，保证色弱 / 小屏也一眼可辨。
const PATTERN_SHAPES = {
  ring: '<circle cx="24" cy="24" r="13" fill="none"/>',
  triangle: '<path d="M24 10 L39 35.5 H9 Z" fill="none"/>',
  diamond: '<path d="M24 7.5 L40.5 24 L24 40.5 L7.5 24 Z" fill="none"/>',
  star: '<path d="M24 6.8 L29.2 17.6 L41.2 19.4 L32.5 28 L34.6 40.2 L24 34.6 L13.4 40.2 L15.5 28 L6.8 19.4 L18.8 17.6 Z" fill="none"/>',
  hex: '<path d="M24 7 L38.7 15.5 V32.5 L24 41 L9.3 32.5 V15.5 Z" fill="none"/>',
};

const PLAYER_COLORS = ['#ff5c8a', '#3ee6ff'];

// ---- Season 2「深水回响」常量（与 server/games/echo-grid.js 同序） ----
const X_GRID = 6;
const X_TILE_COUNT = 36;
const X_COLORS = [
  ...COLORS,
  { key: 'rose', name: '玫红', light: '#ffc2dd', base: '#ff5ca8', dark: '#b01f66', glow: 'rgba(255,92,168,.55)' },
];
const X_PATTERNS = [
  { key: 'ring', name: '圆环' },
  { key: 'triangle', name: '三角' },
  { key: 'star', name: '星芒' },
];
const X_ECHOES = [
  { key: 'low', name: '低鸣' },
  { key: 'high', name: '高鸣' },
];
const X_SEND_GAP_MS = 160;
const X_MAX_QUEUED = 4;
const X_BRIEF_AUTO_MS = 8000;

const DIRS = {
  up: { dr: -1, dc: 0 },
  down: { dr: 1, dc: 0 },
  left: { dr: 0, dc: -1 },
  right: { dr: 0, dc: 1 },
};

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const clampInt = (v, a, b) => Math.max(a, Math.min(b, Math.round(v)));
const arrEq = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
const isTileCode = (v) => Number.isInteger(v) && v >= 0 && v < TILE_COUNT;
const isCell = (v) => Number.isInteger(v) && v >= 0 && v < GRID;
const perfNow = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now());

function patternIcon(index) {
  const def = PATTERNS[index] || PATTERNS[0];
  const shape = PATTERN_SHAPES[def.key] || PATTERN_SHAPES.ring;
  return `<svg class="eg-pat" viewBox="0 0 48 48" aria-hidden="true" focusable="false"><g class="eg-pat__ink">${shape}</g><g class="eg-pat__fill">${shape}</g></svg>`;
}

function roleText(kind) {
  return kind === 'pattern' ? '图案' : '颜色';
}

function clockText(ms) {
  const total = Math.max(0, Math.ceil(ms / 1000));
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

const ARROW_SVG =
  '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M5 15.5 L12 8.5 L19 15.5" fill="none" stroke="currentColor" stroke-width="3.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';

export default {
  id: 'echo-grid',

  async create(ctx) {
    const stage = ctx && ctx.stage;
    if (!stage || typeof stage.appendChild !== 'function') {
      throw new Error('echo-grid: ctx.stage is required');
    }
    const au = (ctx && ctx.audio) || audio;
    const mySlot = ctx && ctx.mySlot === 1 ? 1 : 0;
    const otherSlot = 1 - mySlot;
    const rawPlayers = Array.isArray(ctx && ctx.players) ? ctx.players : [];
    const names = [0, 1].map((slot) => {
      const p = rawPlayers.find((x) => x && Number(x.slot) === slot);
      const n = p && typeof p.name === 'string' ? p.name.trim().slice(0, 12) : '';
      return n || (slot === 0 ? '玩家一' : '玩家二');
    });
    const myName = names[mySlot];
    const otherName = names[otherSlot];
    const myColor = PLAYER_COLORS[mySlot];
    const otherColor = PLAYER_COLORS[otherSlot];
    const net = ctx && ctx.net && typeof ctx.net.sendInput === 'function' ? ctx.net : null;

    function sfx(name, opts) {
      try {
        if (au && typeof au.sfx === 'function') au.sfx(name, opts || {});
      } catch {
        /* 声音永远不能影响游戏 */
      }
    }

    // 保证进入本游戏时有 hub 音乐；重复调用同一曲不会重启。
    try {
      if (au && typeof au.startMusic === 'function') au.startMusic('hub');
    } catch {
      /* ignore */
    }

    /* =====================================================================
     * 0. 本地状态（只用于表现；权威状态来自 onState）
     * ===================================================================== */
    const S = {
      destroyed: false,
      raf: 0,
      visible: true,
      lastFrame: 0,
      hasState: false,
      phase: 'boot',
      round: 1,
      totalRounds: ROUNDS,
      tiles: null,
      boardReady: false,
      tilesKey: '',
      lit: [],
      litSet: new Set(),
      pos: [[GRID - 1, 0], [0, GRID - 1]],
      posKeys: ['', ''],
      locked: [false, false],
      remainingMs: TOTAL_MS,
      elapsedMs: 0,
      errors: 0,
      remainingAt: 0,
      lastClockText: '',
      lastSec: Math.ceil(TOTAL_MS / 1000),
      warned30: false,
      clue: null,
      clueKind: mySlot === 0 ? 'color' : 'pattern',
      clueValue: -1,
      clueLabel: '',
      clueKey: null,
      // 输入队列
      moveQueue: [],
      lastMoveSentAt: -Infinity,
      confirmQueued: false,
      pendingConfirm: false,
      pendingConfirmAt: 0,
      // 瞬态表现
      flashQueue: [],
      flashBusy: false,
      flashTimer: null,
      timers: new Set(),
      rulesOpen: false,
      over: null,
      overFailed: false,
      warnedYou: false,
      placedOnce: false,
      layoutRaf: 0,
      resizeObserver: null,
      winResizeBound: false,
      wide: true,
      msg: '',
      msgTone: 'info',
      tokenText: [mySlot === 0 ? '你' : 'TA', mySlot === 1 ? '你' : 'TA'],
      // Season 2「深水回响」状态
      deep: false,
      briefing: false,
      briefShown: false,
      briefAt: 0,
      choiceSent: false,
      choiceAt: 0,
      choiceTries: 0,
      lastChoice: null,
      xHasState: false,
      xPhase: 'boot',
      xRound: 1,
      xTotalRounds: 7,
      xTotalMs: 200000,
      xRemainingMs: 200000,
      xRemainingAt: 0,
      xElapsedMs: 0,
      xErrors: 0,
      xTiles: null,
      xTilesKey: '',
      xBoardReady: false,
      xPos: [[X_GRID - 1, 0], [0, X_GRID - 1]],
      xPosKey: '',
      xLocked: [false, false],
      xLit: [],
      xPendingConfirm: false,
      xPendingConfirmAt: 0,
      xConfirmQueued: false,
      xMoveQueue: [],
      xLastMoveSentAt: -Infinity,
      xEnergy: 1,
      xEnergyMax: 5,
      xFreezeRemainingMs: 0,
      xFreezeMs: 5000,
      xEchoHint: null,
      xSpecial: { wild: -1, warps: [], seals: [] },
      xRoleSwapped: false,
      xSwapRound: 5,
      xRoles: ['color', 'pattern'],
      xLength: null,
      xModeName: '',
      xClue: null,
      xClueKey: null,
      xPlacedOnce: false,
      xRulesOpen: false,
      xFlashTimer: null,
      xLastClockText: '',
      xMsgText: '',
      xMsgTone: 'info',
      xBriefLeft: -1,
    };

    function later(fn, ms) {
      const id = setTimeout(() => {
        S.timers.delete(id);
        if (!S.destroyed) {
          try {
            fn();
          } catch (err) {
            console.warn('[echo-grid] timer callback error', err);
          }
        }
      }, ms);
      S.timers.add(id);
      return id;
    }

    /* =====================================================================
     * 1. 构建 DOM（所有用户数据都稍后用 textContent 写入，不拼进 HTML）
     * ===================================================================== */
    const root = document.createElement('div');
    root.className = 'eg eg--narrow';
    root.tabIndex = -1;
    root.setAttribute('role', 'application');
    root.setAttribute('aria-label', '回声灯阵：双人合作解谜');
    S.root = root;

    const initialOwnKind = roleText(mySlot === 0 ? 'color' : 'pattern');
    const initialOtherKind = roleText(mySlot === 0 ? 'pattern' : 'color');

    const tilesHtml = Array.from(
      { length: TILE_COUNT },
      (_, i) =>
        `<div class="eg-tile eg-tile--wait" data-i="${i}" role="img" aria-label="第 ${Math.floor(i / GRID) + 1} 行第 ${(i % GRID) + 1} 列的灯砖"><span class="eg-tile__shine" aria-hidden="true"></span><span class="eg-tile__pat" aria-hidden="true"></span><span class="eg-tile__lit" aria-hidden="true">✦</span></div>`,
    ).join('');

    const pipsHtml = Array.from(
      { length: ROUNDS },
      (_, i) => `<span class="eg-pip" data-round="${i + 1}"><i aria-hidden="true"></i><em>${i + 1}</em></span>`,
    ).join('');

    const xTilesHtml = Array.from(
      { length: X_TILE_COUNT },
      (_, i) =>
        `<div class="egx-tile" data-xi="${i}" role="img"><span class="egx-tile__shine" aria-hidden="true"></span><span class="egx-tile__pat" aria-hidden="true"></span><span class="egx-tile__echo" aria-hidden="true"></span><span class="egx-tile__badge" aria-hidden="true"></span><span class="egx-tile__lit" aria-hidden="true">✦</span></div>`,
    ).join('');
    const xPipsHtml = Array.from({ length: 8 }, (_, i) => `<span class="egx-pip" data-x-pip="${i + 1}"></span>`).join('');

    root.innerHTML = `
      <div class="eg__bg" aria-hidden="true">
        <span class="eg__bg-glow eg__bg-glow--a"></span>
        <span class="eg__bg-glow eg__bg-glow--b"></span>
        <span class="eg__bg-glow eg__bg-glow--c"></span>
        <span class="eg__bg-rings"></span>
        <span class="eg__bg-grid"></span>
        <span class="eg__bg-stars"></span>
        <span class="eg__bg-scan"></span>
      </div>

      <div class="eg__shell">
        <header class="eg__hud">
          <div class="eg__id" aria-hidden="true">
            <span class="eg__id-mark">EG</span>
            <div class="eg__id-text">
              <span class="eg__id-cn">回声灯阵</span>
              <span class="eg__id-en">ECHO GRID · CO-OP</span>
            </div>
          </div>

          <div class="eg__rounds" aria-label="回合进度">
            <div class="eg__rounds-head">
              <span class="eg__rounds-label">回合</span>
              <b class="eg__rounds-num" id="eg-round-num">1 / ${ROUNDS}</b>
            </div>
            <div class="eg__pips" id="eg-pips" role="img" aria-label="已点亮 0 / ${ROUNDS} 回合">${pipsHtml}</div>
          </div>

          <div class="eg__timer" id="eg-timer">
            <div class="eg__timer-head">
              <span class="eg__timer-label">
                <svg class="eg__hourglass" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M6.5 3.5 H17.5 M6.5 20.5 H17.5 M8 3.5 C8 8.4 12 9.4 12 12 C12 14.6 8 15.6 8 20.5 M16 3.5 C16 8.4 12 9.4 12 12 C12 14.6 16 15.6 16 20.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>
                剩余
              </span>
              <b class="eg__timer-value" id="eg-time">03:00</b>
            </div>
            <div class="eg__bar" id="eg-bar" role="progressbar" aria-label="剩余时间" aria-valuemin="0" aria-valuemax="180" aria-valuenow="180" aria-valuetext="3 分 0 秒">
              <i class="eg__bar-fill" id="eg-bar-fill"></i>
              <span class="eg__bar-ticks" aria-hidden="true"></span>
            </div>
          </div>

          <button class="eg__rules-btn" id="eg-rules-btn" type="button" aria-haspopup="dialog" aria-expanded="false" aria-label="查看规则">
            <span class="eg__rules-btn-ico" aria-hidden="true">?</span><span class="eg__rules-btn-txt">规则</span>
          </button>
        </header>

        <main class="eg__main">
          <section class="eg__stage" aria-label="灯阵区">
            <div class="eg__board-frame" id="eg-board-frame">
              <span class="eg__corner eg__corner--tl" aria-hidden="true"></span>
              <span class="eg__corner eg__corner--tr" aria-hidden="true"></span>
              <span class="eg__corner eg__corner--bl" aria-hidden="true"></span>
              <span class="eg__corner eg__corner--br" aria-hidden="true"></span>
              <div class="eg__board" id="eg-board" role="group" aria-label="5 乘 5 灯阵，每格都有一种颜色和一个图案">${tilesHtml}
                <div class="eg__tokens" id="eg-tokens" aria-hidden="true">
                  <div class="eg-token eg-token--0" id="eg-token-0" data-slot="0"><span class="eg-token__txt">你</span><span class="eg-token__check" aria-hidden="true">✓</span></div>
                  <div class="eg-token eg-token--1" id="eg-token-1" data-slot="1"><span class="eg-token__txt">TA</span><span class="eg-token__check" aria-hidden="true">✓</span></div>
                </div>
                <div class="eg__fx" id="eg-fx" aria-hidden="true"></div>
              </div>
            </div>
            <div class="eg__legend" aria-hidden="true">
              <span class="eg__legend-item"><i style="--dot:${myColor}"></i><b>你</b><span></span></span>
              <span class="eg__legend-item"><i style="--dot:${otherColor}"></i><b>TA</b><span></span></span>
              <span class="eg__legend-sep">·</span>
              <span class="eg__legend-hint">两人可以站在同一格</span>
            </div>
          </section>

          <aside class="eg__side">
            <section class="eg__clue-card" id="eg-clue-card" aria-label="你的私密线索">
              <div class="eg__clue-head">
                <span class="eg__clue-kicker"><i aria-hidden="true"></i>SECRET CLUE <em>·</em> 只有你看得到</span>
                <span class="eg__clue-stamp" aria-hidden="true">PRIVATE</span>
              </div>
              <div class="eg__clue-body">
                <div class="eg__clue-visual" id="eg-clue-visual"><span class="eg__clue-q" aria-hidden="true">?</span></div>
                <div class="eg__clue-copy">
                  <p class="eg__clue-you">你看到：<b id="eg-clue-kind">${initialOwnKind}</b></p>
                  <p class="eg__clue-value" id="eg-clue-value-wrap"><strong id="eg-clue-value">等待线索</strong></p>
                  <p class="eg__clue-partner"><span class="eg__clue-partner-label">搭档看到：<b id="eg-clue-partner-kind">${initialOtherKind}</b></span><span class="eg__clue-ask">问 TA 是什么</span></p>
                </div>
              </div>
              <p class="eg__clue-tip" id="eg-clue-tip">把线索说出口，再一起找那块砖。</p>
            </section>

            <section class="eg__status" aria-label="双方锁定状态">
              <div class="eg__locks">
                <div class="eg__lock eg__lock--me" id="eg-lock-me">
                  <span class="eg__lock-dot" aria-hidden="true"></span>
                  <span class="eg__lock-who"><b>你</b><em id="eg-name-me"></em></span>
                  <span class="eg__lock-state" id="eg-lock-me-state">移动中</span>
                </div>
                <div class="eg__lock eg__lock--partner" id="eg-lock-partner">
                  <span class="eg__lock-dot" aria-hidden="true"></span>
                  <span class="eg__lock-who"><b>搭档</b><em id="eg-name-partner"></em></span>
                  <span class="eg__lock-state" id="eg-lock-partner-state">移动中</span>
                </div>
              </div>
              <p class="eg__msg" id="eg-msg" data-tone="info">把两条线索说出口，一起站到那块砖上。</p>
            </section>

            <section class="eg__controls" aria-label="操作">
              <div class="eg__dpad" id="eg-dpad" role="group" aria-label="方向键：逐格移动">
                <button class="eg__key eg__key--up" type="button" data-dir="up" aria-label="向上移动一格">${ARROW_SVG}</button>
                <button class="eg__key eg__key--left" type="button" data-dir="left" aria-label="向左移动一格">${ARROW_SVG}</button>
                <span class="eg__dpad-core" aria-hidden="true"><i></i></span>
                <button class="eg__key eg__key--right" type="button" data-dir="right" aria-label="向右移动一格">${ARROW_SVG}</button>
                <button class="eg__key eg__key--down" type="button" data-dir="down" aria-label="向下移动一格">${ARROW_SVG}</button>
              </div>
              <div class="eg__confirm-col">
                <button class="eg__confirm" id="eg-confirm" type="button" aria-label="确认站定的灯砖">
                  <span class="eg__confirm-ring" aria-hidden="true"></span>
                  <b class="eg__confirm-main" id="eg-confirm-main">确认</b>
                  <span class="eg__confirm-sub" id="eg-confirm-sub">ENTER / 空格</span>
                </button>
                <p class="eg__keys-hint" id="eg-keys-hint">WASD / ↑↓←→ 移动 · Enter / 空格 确认</p>
              </div>
            </section>
          </aside>
        </main>
      </div>

      <div class="egx" id="egx" aria-label="深水回响灯阵">
        <header class="egx__hud">
          <div class="egx__brand"><b>EG</b><span>深水回响<em data-x-mode-name>标准回声</em></span></div>
          <div class="egx__round"><span>回合</span><b data-x-round>1 / 7</b><div class="egx__pips" data-x-pips>${xPipsHtml}</div></div>
          <div class="egx__timer" data-x-timer>
            <span>剩余</span><b data-x-time>03:20</b>
            <i class="egx__bar"><em data-x-bar></em></i>
            <small data-x-freeze hidden>定格中</small>
          </div>
          <button class="egx__rules-btn" type="button" data-x-rules-btn>规则</button>
        </header>
        <main class="egx__main">
          <section class="egx__stage" aria-label="灯阵区">
            <div class="egx__board" id="egx-board" data-x-board role="group" aria-label="6 乘 6 回响灯阵，每格有颜色、图案与回响">${xTilesHtml}
              <div class="egx__tokens" aria-hidden="true"><div class="egx__token egx__token--0" data-x-token="0">你</div><div class="egx__token egx__token--1" data-x-token="1">TA</div></div>
              <div class="egx__fx" data-x-fx aria-hidden="true"></div>
            </div>
            <div class="egx__hint">WASD / 方向键移动 · Enter / 空格确认 · Q 换位 · E 定格</div>
          </section>
          <aside class="egx__side">
            <section class="egx__clue" data-x-clue aria-label="你的私密线索">
              <div class="egx__clue-head"><span>私密线索</span><em>只有你看得到</em></div>
              <div class="egx__clue-body">
                <div class="egx__clue-vis" data-x-clue-vis><span class="egx__clue-q" aria-hidden="true">?</span></div>
                <div class="egx__clue-copy">
                  <p>你看到：<b data-x-clue-kind>颜色</b></p>
                  <p class="egx__clue-val" data-x-clue-val>等待线索</p>
                  <p class="egx__clue-other">搭档看到：<b data-x-clue-other>图案</b></p>
                </div>
              </div>
            </section>
            <section class="egx__echo" data-x-echo-wrap>
              <div class="egx__echo-head"><span>公开线索 · 回响</span><em>所有人可见</em></div>
              <b class="egx__echo-val" data-x-echo>—</b>
              <p class="egx__echo-tip">颜色 + 图案 + 回响 才唯一确定目标砖</p>
            </section>
            <section class="egx__energy">
              <div class="egx__energy-head"><span>回响能量</span><b data-x-energy>1 / 5</b></div>
              <div class="egx__energy-pips" data-x-energy-pips><i></i><i></i><i></i><i></i><i></i></div>
              <div class="egx__skills">
                <button class="egx__skill" type="button" data-x-skill="swap"><b>换位</b><small>Q · 1 能量</small><span>交换两人位置</span></button>
                <button class="egx__skill" type="button" data-x-skill="freeze"><b>定格</b><small>E · 1 能量</small><span>倒计时暂停 5 秒</span></button>
              </div>
            </section>
            <section class="egx__roles" data-x-roles></section>
            <section class="egx__status">
              <div class="egx__lock" data-x-lock="0"><i></i><b>你</b><span data-x-lock-state="0">移动中</span></div>
              <div class="egx__lock" data-x-lock="1"><i></i><b>搭档</b><span data-x-lock-state="1">移动中</span></div>
              <p class="egx__msg" data-x-msg data-tone="info">和搭档对一下颜色、图案、回响。</p>
            </section>
            <div class="egx__controls">
              <div class="egx__dpad" role="group" aria-label="方向键：逐格移动">
                <button type="button" data-x-dir="up" aria-label="向上移动一格">↑</button>
                <button type="button" data-x-dir="left" aria-label="向左移动一格">←</button>
                <button type="button" data-x-dir="down" aria-label="向下移动一格">↓</button>
                <button type="button" data-x-dir="right" aria-label="向右移动一格">→</button>
              </div>
              <button class="egx__confirm" type="button" data-x-confirm><b data-x-confirm-main>确认</b><small>Enter / 空格</small></button>
            </div>
          </aside>
        </main>
        <div class="egx__flash" data-x-flash aria-hidden="true"><b data-x-flash-title></b><span data-x-flash-sub></span></div>
      </div>

      <div class="egx-brief" id="egx-brief" hidden>
        <div class="egx-brief__card" role="dialog" aria-modal="true" aria-labelledby="egx-brief-title">
          <p class="egx-brief__kicker">SEASON 2 · 深水回响</p>
          <h2 id="egx-brief-title">回声灯阵 · 选一种难度</h2>
          <p class="egx-brief__lead">6×6 灯阵，多出第三维线索「回响」；还有星辉/跃迁/封印砖、角色互换和团队技能。两人必须把各自看到的线索说出口。</p>
          <div class="egx-brief__modes">
            <button type="button" class="egx-brief__mode" data-x-mode="standard"><b>标准回声</b><em>7 回合 · 200 秒</em><span>推荐 · 完整体验</span></button>
            <button type="button" class="egx-brief__mode" data-x-mode="long"><b>深水长局</b><em>8 回合 · 240 秒</em><span>更长更耐玩</span></button>
            <button type="button" class="egx-brief__mode egx-brief__mode--classic" data-x-mode="classic"><b>经典回声</b><em>5 回合 · 180 秒</em><span>Season 1 的 5×5 玩法</span></button>
          </div>
          <p class="egx-brief__auto" data-x-brief-auto>8 秒后自动开始「标准回声」…</p>
          <p class="egx-brief__keys">键盘 1 / 2 / 3 也可选择</p>
        </div>
      </div>

      <div class="egx-rules" id="egx-rules" hidden>
        <div class="egx-rules__scrim" data-x-rules-close></div>
        <div class="egx-rules__card" role="dialog" aria-modal="true" aria-labelledby="egx-rules-title">
          <button class="egx-rules__close" type="button" data-x-rules-close aria-label="关闭规则">×</button>
          <p class="egx-rules__kicker">DEEP ECHO · 规则</p>
          <h2 id="egx-rules-title">6×6 · 第三维回响 · 团队技能</h2>
          <ul class="egx-rules__list">
            <li><b>三样都对才唯一。</b>你看到「颜色」或「图案」其中一样（第 5 回合起两人互换）；「回响」（低鸣/高鸣）公开给所有人。颜色 + 图案 + 回响 = 唯一目标砖。</li>
            <li><b>两人都站对。</b>站到目标砖上按确认；都确认且都对才点亮。错了扣 5 秒并解锁。</li>
            <li><b>特殊砖。</b>星辉（✦）是万能位：一人在目标、一人在星辉也算命中；两人都在星辉不算。跃迁（⇄）踩上会传送到另一块；封印（封）不能进入。特殊砖永不作目标。</li>
            <li><b>回响能量。</b>初始 1、上限 5；每点亮一回合 +1；两人在 1 秒内先后确认（同步共鸣）再 +1。可花 1 能量：换位（交换位置）/ 定格（倒计时暂停 5 秒）。</li>
            <li><b>7 / 8 回合。</b>标准回声 7 回合 200 秒；深水长局 8 回合 240 秒。时间耗尽灯阵熄灭。</li>
          </ul>
          <p class="egx-rules__note">阅读时计时不会暂停。按 Esc 或点空白处关闭。</p>
        </div>
      </div>

      <div class="eg__flash" id="eg-flash" aria-hidden="true"><span class="eg__flash-title" id="eg-flash-title"></span><span class="eg__flash-sub" id="eg-flash-sub"></span></div>

      <div class="eg__rules" id="eg-rules" hidden>
        <div class="eg__rules-scrim" data-eg="close-rules"></div>
        <div class="eg__rules-card" role="dialog" aria-modal="true" aria-labelledby="eg-rules-title">
          <button class="eg__rules-close" id="eg-rules-close" type="button" aria-label="关闭规则"><span aria-hidden="true">×</span></button>
          <p class="eg__rules-kicker">HOW TO PLAY <i>·</i> 玩法</p>
          <h2 id="eg-rules-title">一人一半，才看得见整块砖</h2>
          <ol class="eg__rules-list">
            <li><b>你的线索只有一半。</b>你看到的是<b>${initialOwnKind}</b>，搭档看到的是<b>${initialOtherKind}</b>；把各自看到的说出口，两条线索的交点才是目标砖。</li>
            <li><b>两人都站对才算数。</b>用 WASD / 方向键（或屏幕方向键）逐格移动，站到认定的砖上按「确认」——锁定后本回合不能再移动。两个人都确认且都站在目标砖上，灯砖才会亮。</li>
            <li><b>错了扣 5 秒。</b>两人都确认但没对上，剩余时间 -5 秒，双方解锁重来；时间被扣到 0 也算失败。</li>
            <li><b>5 回合 / 180 秒。</b>点亮 5 块砖即通关，剩余时间越多越漂亮；时间耗尽，灯阵熄灭。</li>
          </ol>
          <div class="eg__rules-legend" id="eg-rules-legend" aria-hidden="true"></div>
          <p class="eg__rules-note">阅读时计时不会暂停。按 Esc 或点空白处关闭。</p>
        </div>
      </div>

      <div class="eg__end" id="eg-end" hidden aria-live="off">
        <div class="eg__end-inner">
          <p class="eg__end-kicker" id="eg-end-kicker">CO-OP CLEAR</p>
          <h2 class="eg__end-title" id="eg-end-title">灯阵全亮</h2>
          <p class="eg__end-summary" id="eg-end-summary"></p>
          <ul class="eg__end-notes" id="eg-end-notes"></ul>
          <p class="eg__end-wait" id="eg-end-wait">和搭档击个掌，结算马上到…</p>
        </div>
      </div>

      <p class="eg__sr" id="eg-sr" role="status" aria-live="polite"></p>
    `;

    const q = (sel) => root.querySelector(sel);
    const el = {
      shell: q('.eg__shell'),
      hud: q('.eg__hud'),
      roundNum: q('#eg-round-num'),
      pips: q('#eg-pips'),
      timer: q('#eg-timer'),
      time: q('#eg-time'),
      bar: q('#eg-bar'),
      barFill: q('#eg-bar-fill'),
      rulesBtn: q('#eg-rules-btn'),
      rules: q('#eg-rules'),
      rulesClose: q('#eg-rules-close'),
      rulesLegend: q('#eg-rules-legend'),
      stage: q('.eg__stage'),
      frame: q('#eg-board-frame'),
      board: q('#eg-board'),
      tokens: q('#eg-tokens'),
      token0: q('#eg-token-0'),
      token1: q('#eg-token-1'),
      fx: q('#eg-fx'),
      legend: q('.eg__legend'),
      clueCard: q('#eg-clue-card'),
      clueVisual: q('#eg-clue-visual'),
      clueKind: q('#eg-clue-kind'),
      clueValue: q('#eg-clue-value'),
      cluePartnerKind: q('#eg-clue-partner-kind'),
      clueTip: q('#eg-clue-tip'),
      lockMe: q('#eg-lock-me'),
      lockPartner: q('#eg-lock-partner'),
      lockMeState: q('#eg-lock-me-state'),
      lockPartnerState: q('#eg-lock-partner-state'),
      lockMeName: q('#eg-name-me'),
      lockPartnerName: q('#eg-name-partner'),
      msg: q('#eg-msg'),
      dpadButtons: Array.from(root.querySelectorAll('.eg__key')),
      confirm: q('#eg-confirm'),
      confirmMain: q('#eg-confirm-main'),
      confirmSub: q('#eg-confirm-sub'),
      keysHint: q('#eg-keys-hint'),
      flash: q('#eg-flash'),
      flashTitle: q('#eg-flash-title'),
      flashSub: q('#eg-flash-sub'),
      end: q('#eg-end'),
      endKicker: q('#eg-end-kicker'),
      endTitle: q('#eg-end-title'),
      endSummary: q('#eg-end-summary'),
      endNotes: q('#eg-end-notes'),
      endWait: q('#eg-end-wait'),
      sr: q('#eg-sr'),
    };
    S.el = el;
    S.tileEls = Array.from(root.querySelectorAll('.eg-tile'));
    S.pipEls = Array.from(root.querySelectorAll('.eg-pip'));
    S.tokEls = [el.token0, el.token1];

    // 玩家名 / 颜色（只用 textContent 写入）
    el.lockMeName.textContent = myName;
    el.lockPartnerName.textContent = otherName;
    el.lockMe.style.setProperty('--pc', myColor);
    el.lockPartner.style.setProperty('--pc', otherColor);
    el.msg.textContent = '把两条线索说出口，一起站到那块砖上。';
    const legendNames = Array.from(root.querySelectorAll('.eg__legend-item span'));
    if (legendNames[0]) legendNames[0].textContent = myName;
    if (legendNames[1]) legendNames[1].textContent = otherName;
    S.tokEls[0].querySelector('.eg-token__txt').textContent = S.tokenText[0];
    S.tokEls[1].querySelector('.eg-token__txt').textContent = S.tokenText[1];
    S.tokEls[mySlot].classList.add('is-mine');
    S.tokEls[mySlot].setAttribute('data-mine', '1');
    el.lockMe.classList.add('is-mine');

    // 规则浮层里的颜色 / 图案图例
    el.rulesLegend.innerHTML =
      `<div class="eg__lg-row"><b>5 种颜色</b>${COLORS.map(
        (c) => `<span class="eg__lg"><i class="eg__lg-swatch" style="--ca:${c.light};--cb:${c.base};--cc:${c.dark}"></i>${c.name}</span>`,
      ).join('')}</div><div class="eg__lg-row"><b>5 种图案</b>${PATTERNS.map(
        (p, i) => `<span class="eg__lg"><i class="eg__lg-pat">${patternIcon(i)}</i>${p.name}</span>`,
      ).join('')}</div>`;

    stage.appendChild(root);

    /* =====================================================================
     * 2. 基础 UI 更新
     * ===================================================================== */
    function announceSr(text) {
      if (!text || !el.sr) return;
      el.sr.textContent = text;
    }

    function setMsg(text, tone = 'info') {
      S.msg = text;
      S.msgTone = tone;
      if (el.msg) {
        el.msg.textContent = text;
        el.msg.dataset.tone = tone;
      }
    }

    function clueSentence() {
      const kind = S.clueKind || (mySlot === 0 ? 'color' : 'pattern');
      const value = S.clueValue;
      const label = S.clueLabel || (value >= 0 ? (kind === 'color' ? COLORS[value] : PATTERNS[value]).name : '');
      const own = roleText(kind);
      const other = roleText(kind === 'color' ? 'pattern' : 'color');
      const [r, c] = S.pos[mySlot];
      return `第 ${S.round} 回合。你看到：${own}${label}。搭档看到：${other}。你的位置在第 ${r + 1} 行第 ${c + 1} 列。`;
    }

    function applyClue(clue, { animate = false, announce = false } = {}) {
      const kind = clue && (clue.kind === 'color' || clue.kind === 'pattern') ? clue.kind : mySlot === 0 ? 'color' : 'pattern';
      const ownText = roleText(kind);
      const otherText = roleText(kind === 'color' ? 'pattern' : 'color');
      const okValue = clue && Number.isInteger(clue.value) && clue.value >= 0 && clue.value < 5;
      const value = okValue ? clue.value : -1;
      const fallback = value >= 0 ? (kind === 'color' ? COLORS[value] : PATTERNS[value]).name : '';
      const label = clue && typeof clue.label === 'string' && clue.label.trim() ? clue.label.trim() : fallback;
      S.clueKind = kind;
      S.clueValue = value;
      S.clueLabel = label;
      S.clueKey = `${S.round}:${kind}:${value}:${label}`;

      el.clueKind.textContent = ownText;
      el.cluePartnerKind.textContent = otherText;
      el.clueValue.textContent = value >= 0 ? label : '等待线索';
      el.clueCard.dataset.kind = kind;
      el.clueCard.classList.toggle('is-waiting', value < 0);
      el.clueCard.classList.toggle('eg__clue-card--pattern', kind === 'pattern');

      if (value < 0) {
        el.clueVisual.innerHTML = '<span class="eg__clue-q" aria-hidden="true">?</span>';
      } else if (kind === 'color') {
        const cCol = COLORS[value];
        el.clueVisual.innerHTML = `<span class="eg__clue-swatch" aria-hidden="true" style="--ca:${cCol.light};--cb:${cCol.base};--cc:${cCol.dark};--cg:${cCol.glow}"><i></i></span>`;
      } else {
        el.clueVisual.innerHTML = `<span class="eg__clue-pattern" aria-hidden="true">${patternIcon(value)}</span>`;
      }

      el.clueTip.textContent =
        kind === 'color'
          ? '把你的颜色说给搭档听，也听听 TA 的图案。'
          : '把你的图案说给搭档听，也听听 TA 的颜色。';
      el.clueCard.setAttribute(
        'aria-label',
        `你的私密线索：你看到的是${ownText}${value >= 0 ? `，${label}` : '，等待线索'}；搭档看到的是${otherText}，需要问 TA。`,
      );
      // 只读调试 / E2E 用：方便外部读出本设备线索，不参与任何判定。
      el.clueCard.dataset.kind = kind;
      el.clueCard.dataset.value = String(value);
      el.clueCard.dataset.label = label;

      if (animate) {
        el.clueCard.classList.remove('is-new');
        void el.clueCard.offsetWidth;
        el.clueCard.classList.add('is-new');
        later(() => el.clueCard.classList.remove('is-new'), 750);
      }
      if (announce) announceSr(clueSentence());
    }

    function resetInputIntent() {
      S.moveQueue.length = 0;
      S.confirmQueued = false;
      S.pendingConfirm = false;
      S.pendingConfirmAt = 0;
      updateControls();
    }

    function updateLocks() {
      const playing = S.phase === 'playing';
      const mineLocked = playing && !!S.locked[mySlot];
      const otherLocked = playing && !!S.locked[otherSlot];
      const pending = S.pendingConfirm && playing;
      el.lockMe.classList.toggle('is-on', mineLocked || pending);
      el.lockPartner.classList.toggle('is-on', otherLocked);
      el.lockMeState.textContent = S.phase === 'over' ? '本局结束' : mineLocked ? '已锁定' : pending ? '确认中…' : '移动中';
      el.lockPartnerState.textContent = S.phase === 'over' ? '本局结束' : otherLocked ? '已锁定' : '移动中';
      el.lockMe.setAttribute(
        'aria-label',
        `你：${mineLocked ? '已锁定' : pending ? '确认中' : playing ? '移动中' : '本局结束'}`,
      );
      el.lockPartner.setAttribute('aria-label', `搭档：${otherLocked ? '已锁定' : playing ? '移动中' : '本局结束'}`);
    }

    function updateControls() {
      const playing = S.hasState && S.phase === 'playing';
      const mineLocked = playing && !!S.locked[mySlot];
      const otherLocked = playing && !!S.locked[otherSlot];
      const canMove = playing && !mineLocked && !S.pendingConfirm && !S.confirmQueued && !S.rulesOpen;
      for (const b of el.dpadButtons) b.disabled = !canMove;
      el.confirm.disabled = !playing || mineLocked || S.pendingConfirm || S.rulesOpen;
      el.confirm.classList.toggle('is-locked', mineLocked);
      el.confirm.classList.toggle('is-urgent', playing && !mineLocked && otherLocked && !S.pendingConfirm);
      el.confirm.classList.toggle('is-queued', playing && S.confirmQueued && !S.pendingConfirm);
      el.confirm.classList.toggle('is-off', S.phase === 'over');

      let main = '确认';
      let sub = S.wide ? 'ENTER / 空格' : '站定后按';
      if (S.phase === 'over') {
        main = '本局结束';
        sub = '看看结算';
      } else if (mineLocked) {
        main = '已锁定';
        sub = '等搭档确认…';
      } else if (S.pendingConfirm) {
        main = '已确认';
        sub = '锁定中…';
      } else if (S.confirmQueued) {
        main = '确认';
        sub = '走完这步就锁定';
      } else if (otherLocked) {
        main = '确认';
        sub = '搭档已锁定！';
      } else if (!S.hasState) {
        main = '准备';
        sub = '灯阵校准中…';
      }
      el.confirmMain.textContent = main;
      el.confirmSub.textContent = sub;
      el.confirm.setAttribute('aria-label', mineLocked ? '你已锁定，等待搭档确认' : '确认站定的灯砖');
    }

    // 只读调试属性：供 lead / E2E 脚本读取表现层状态（真实判定仍只认服务器快照）。
    function publishDebug() {
      root.dataset.mySlot = String(mySlot);
      root.dataset.mode = S.deep ? 'deep' : S.briefing ? 'briefing' : 'classic';
      root.dataset.briefing = S.briefing ? '1' : '0';
      if (S.deep) {
        root.dataset.phase = S.xPhase;
        root.dataset.round = String(S.xRound);
        root.dataset.pos = `${S.xPos[mySlot][0]},${S.xPos[mySlot][1]}`;
        root.dataset.locked = `${S.xLocked[0] ? 1 : 0}${S.xLocked[1] ? 1 : 0}`;
        root.dataset.lit = S.xLit.join(',');
        root.dataset.errors = String(S.xErrors);
        root.dataset.clueKind = S.xClue ? S.xClue.kind : '';
        root.dataset.clueValue = S.xClue ? String(S.xClue.value) : '';
        root.dataset.remaining = String(Math.round(S.xRemainingMs));
        root.dataset.hasState = S.xHasState ? '1' : '0';
        root.dataset.deepRound = String(S.xRound);
        root.dataset.deepEnergy = String(S.xEnergy);
        root.dataset.deepRole = S.xRoles[mySlot];
        root.dataset.deepEcho = S.xEchoHint ? S.xEchoHint.label : '';
        return;
      }
      root.dataset.phase = S.phase;
      root.dataset.round = String(S.round);
      root.dataset.pos = `${S.pos[mySlot][0]},${S.pos[mySlot][1]}`;
      root.dataset.locked = `${S.locked[0] ? 1 : 0}${S.locked[1] ? 1 : 0}`;
      root.dataset.lit = S.lit.join(',');
      root.dataset.errors = String(S.errors);
      root.dataset.clueKind = S.clueKind;
      root.dataset.clueValue = String(S.clueValue);
      root.dataset.remaining = String(Math.round(S.remainingMs));
      root.dataset.hasState = S.hasState ? '1' : '0';
    }

    function updateBoardVisuals() {
      const litCount = S.lit.length;
      const playing = S.phase === 'playing';
      S.litSet = new Set(S.lit);
      for (let i = 0; i < S.pipEls.length; i += 1) {
        const pip = S.pipEls[i];
        const lit = i < litCount;
        pip.classList.toggle('is-lit', lit);
        pip.classList.toggle('is-current', playing && i === litCount && litCount < S.totalRounds);
        pip.classList.toggle('is-failed', !playing && S.overFailed && i === litCount);
        if (lit && Array.isArray(S.tiles) && isTileCode(S.tiles[S.lit[i]])) {
          const c = COLORS[Math.floor(S.tiles[S.lit[i]] / PATTERNS.length)] || COLORS[0];
          pip.style.setProperty('--pc', c.base);
          pip.style.setProperty('--pl', c.light);
        } else {
          pip.style.removeProperty('--pc');
          pip.style.removeProperty('--pl');
        }
      }
      if (el.pips) {
        el.pips.setAttribute(
          'aria-label',
          `已点亮 ${litCount} / ${S.totalRounds} 回合${playing ? `，当前第 ${S.round} 回合` : ''}`,
        );
      }
      el.roundNum.textContent = `${Math.min(S.round, S.totalRounds)} / ${S.totalRounds}`;
      if (S.boardReady) {
        for (let i = 0; i < S.tileEls.length; i += 1) {
          S.tileEls[i].classList.toggle('is-lit', litCount > 0 && S.litSet.has(i));
        }
      }
    }

    /* =====================================================================
     * 3. 灯阵 / 棋子 / 特效
     * ===================================================================== */
    function renderBoard() {
      if (!Array.isArray(S.tiles)) return;
      for (let i = 0; i < TILE_COUNT; i += 1) {
        const node = S.tileEls[i];
        if (!node) continue;
        const code = S.tiles[i];
        const ci = Math.floor(code / PATTERNS.length);
        const pi = code % PATTERNS.length;
        const color = COLORS[ci] || COLORS[0];
        const pat = PATTERNS[pi] || PATTERNS[0];
        node.className = `eg-tile eg-tile--${color.key}`;
        node.dataset.color = String(ci);
        node.dataset.pattern = String(pi);
        node.setAttribute('role', 'img');
        node.setAttribute(
          'aria-label',
          `第 ${Math.floor(i / GRID) + 1} 行第 ${(i % GRID) + 1} 列：${color.name}，${pat.name}`,
        );
        node.innerHTML = `<span class="eg-tile__shine" aria-hidden="true"></span><span class="eg-tile__pat" aria-hidden="true">${patternIcon(pi)}</span><span class="eg-tile__lit" aria-hidden="true">✦</span>`;
      }
      S.placedOnce = false;
    }

    function placeTokens(immediate = false) {
      if (!S.boardReady || !S.tileEls.length) return;
      // 用真实 DOM 尺寸定位：格子之间的 gap 不会让两枚棋子压线。
      let tileW = 0;
      for (let i = 0; i < S.tileEls.length; i += 1) {
        if (S.tileEls[i].offsetWidth) {
          tileW = S.tileEls[i].offsetWidth;
          break;
        }
      }
      if (!tileW) return;
      const tok = Math.max(15, Math.round(tileW * 0.5));
      S.root.style.setProperty('--tok', `${tok}px`);
      const sameCell = S.pos[0][0] === S.pos[1][0] && S.pos[0][1] === S.pos[1][1];
      for (const slot of [0, 1]) {
        const idx = S.pos[slot][0] * GRID + S.pos[slot][1];
        const tile = S.tileEls[idx];
        const token = S.tokEls[slot];
        if (!tile || !token) continue;
        const cx = tile.offsetLeft + tile.offsetWidth / 2;
        const cy = tile.offsetTop + tile.offsetHeight / 2;
        const ox = sameCell ? (slot === 0 ? -1 : 1) * (tile.offsetWidth * 0.25) : 0;
        const x = Math.round((cx + ox - tok / 2) * 10) / 10;
        const y = Math.round((cy - tok / 2) * 10) / 10;
        if (immediate) token.style.transition = 'none';
        token.style.transform = `translate3d(${x}px, ${y}px, 0)`;
        if (immediate) {
          void token.offsetWidth;
          token.style.transition = '';
        }
      }
      el.tokens.classList.add('is-ready');
    }

    function updateTokens(first) {
      let changed = false;
      for (const slot of [0, 1]) {
        const key = `${S.pos[slot][0]},${S.pos[slot][1]}`;
        if (S.posKeys[slot] !== key) {
          const wasKnown = S.posKeys[slot] !== '';
          S.posKeys[slot] = key;
          changed = true;
          if (wasKnown && !first) {
            const own = slot === mySlot;
            sfx('ui-click', {
              gain: own ? 0.55 : 0.28,
              rate: own ? 1.06 : 0.94,
              pan: slot === 0 ? -0.35 : 0.35,
            });
          }
        }
        const token = S.tokEls[slot];
        if (token) {
          token.classList.toggle('is-locked', S.phase === 'playing' && !!S.locked[slot]);
        }
      }
      if (changed || !S.placedOnce) {
        placeTokens(!S.placedOnce);
        S.placedOnce = true;
      }
    }

    function burstTile(tileIndex, opts = {}) {
      if (!S.boardReady || !isTileCode(tileIndex)) return;
      const tile = S.tileEls[tileIndex];
      if (!tile || !el.fx) return;
      const w = tile.offsetWidth || 40;
      const cx = tile.offsetLeft + w / 2;
      const cy = tile.offsetTop + tile.offsetHeight / 2;
      const burst = document.createElement('span');
      burst.className = 'eg-burst';
      burst.style.transform = `translate(${cx}px, ${cy}px)`;
      burst.style.setProperty('--span', `${Math.round(w * (opts.big ? 3.6 : 2.5))}px`);
      const colors = ['#fff4e6', '#7cf7d4', '#b388ff', '#ffd27a'];
      let sparks = '';
      for (let i = 0; i < 8; i += 1) {
        const a = (Math.PI * 2 * i) / 8 + 0.35;
        const dist = w * (opts.big ? 1.55 : 1.15);
        const dx = Math.round(Math.cos(a) * dist);
        const dy = Math.round(Math.sin(a) * dist);
        sparks += `<i class="eg-burst__spark" style="--dx:${dx}px;--dy:${dy}px;--sc:${colors[i % colors.length]};--sd:${i * 22}ms"></i>`;
      }
      burst.innerHTML = `<i class="eg-burst__ring"></i><i class="eg-burst__ring eg-burst__ring--b"></i>${sparks}`;
      el.fx.appendChild(burst);
      tile.classList.remove('is-burst');
      void tile.offsetWidth;
      tile.classList.add('is-burst');
      later(() => {
        burst.remove();
        tile.classList.remove('is-burst');
      }, 1050);
    }

    function shakeBoard() {
      if (!el.frame) return;
      el.frame.classList.remove('is-shake');
      void el.frame.offsetWidth;
      el.frame.classList.add('is-shake');
      el.timer?.classList.remove('is-hit');
      if (el.timer) {
        void el.timer.offsetWidth;
        el.timer.classList.add('is-hit');
      }
      later(() => {
        el.frame?.classList.remove('is-shake');
        el.timer?.classList.remove('is-hit');
      }, 560);
    }

    /* =====================================================================
     * 4. 大反馈横幅（串行播放）
     * ===================================================================== */
    function pumpFlash() {
      if (S.destroyed || S.flashBusy || !S.flashQueue.length) return;
      const item = S.flashQueue.shift();
      S.flashBusy = true;
      el.flash.className = `eg__flash eg__flash--${item.tone || 'info'} is-on`;
      el.flashTitle.textContent = item.title || '';
      el.flashSub.textContent = item.sub || '';
      const ms = Number.isFinite(item.ms) ? item.ms : 1000;
      S.flashTimer = setTimeout(() => {
        S.flashTimer = null;
        if (S.destroyed) return;
        el.flash.classList.remove('is-on');
        S.flashTimer = setTimeout(() => {
          S.flashTimer = null;
          if (S.destroyed) return;
          S.flashBusy = false;
          pumpFlash();
        }, 170);
      }, ms);
    }

    function queueFlash(item, { priority = false } = {}) {
      if (S.destroyed || !item) return;
      if (priority) {
        S.flashQueue.length = 0;
        if (S.flashTimer) {
          clearTimeout(S.flashTimer);
          S.flashTimer = null;
        }
        S.flashBusy = false;
        el.flash.classList.remove('is-on');
      }
      S.flashQueue.push(item);
      if (S.flashQueue.length > 4) S.flashQueue.splice(0, S.flashQueue.length - 4);
      pumpFlash();
    }

    function stopFlash() {
      S.flashQueue.length = 0;
      if (S.flashTimer) {
        clearTimeout(S.flashTimer);
        S.flashTimer = null;
      }
      S.flashBusy = false;
      if (el.flash) el.flash.classList.remove('is-on');
    }

    function maybeWarn30(dispMs) {
      if (S.warned30 || S.phase !== 'playing' || !S.hasState) return;
      if (dispMs > 30000) return;
      S.warned30 = true;
      sfx('heartbeat', { gain: 0.62 });
      queueFlash({ title: '只剩 30 秒！', sub: '抓紧对线索，别让灯阵熄灭', tone: 'warn', ms: 1250 });
      setMsg('只剩 30 秒了，快和搭档对线索！', 'warn');
    }

    /* =====================================================================
     * 5. 计时显示（只做表现：服务器快照给剩余时间，本地平滑递减）
     * ===================================================================== */
    function refreshTimer(dispMs) {
      const ms = clamp(dispMs, 0, TOTAL_MS);
      const text = clockText(ms);
      if (text !== S.lastClockText) {
        S.lastClockText = text;
        el.time.textContent = text;
        const sec = Math.max(0, Math.ceil(ms / 1000));
        el.bar.setAttribute('aria-valuenow', String(sec));
        el.bar.setAttribute('aria-valuetext', `${Math.floor(sec / 60)} 分 ${sec % 60} 秒`);
      }
      const pct = clamp(ms / TOTAL_MS, 0, 1);
      el.barFill.style.transform = `scaleX(${pct.toFixed(4)})`;
      const playing = S.phase === 'playing' && S.hasState;
      const low = playing && ms <= 30000;
      const critical = playing && ms <= 10000;
      if (S.low !== low) {
        S.low = low;
        root.classList.toggle('is-low', low);
      }
      if (S.critical !== critical) {
        S.critical = critical;
        root.classList.toggle('is-critical', critical);
      }
    }

    function handleCountTicks(ms) {
      if (S.phase !== 'playing' || !S.hasState) return;
      const sec = Math.max(0, Math.ceil(ms / 1000));
      if (sec === S.lastSec) return;
      const prev = S.lastSec;
      S.lastSec = sec;
      if (sec >= 1 && sec <= 10 && prev > sec) {
        sfx('ui-tick', { gain: 0.55, rate: sec <= 3 ? 1.18 : 1 });
      }
    }

    /* =====================================================================
     * 6. 输入：键盘 + 屏幕方向键 + 确认（带节流队列）
     * ===================================================================== */
    function canAct() {
      return S.hasState && S.phase === 'playing' && !S.rulesOpen && !S.locked[mySlot] && !S.deep && !S.briefing;
    }

    function pumpInputs(now) {
      if (S.destroyed || !S.hasState) return;
      if (S.deep || S.briefing || S.phase !== 'playing' || S.locked[mySlot] || S.rulesOpen) {
        if (S.moveQueue.length || S.confirmQueued || S.pendingConfirm) resetInputIntent();
        return;
      }
      // 逐格发送：队列里最多 4 步，每 SEND_GAP_MS 发一步，保证服务端冷却都能通过。
      while (S.moveQueue.length && now - S.lastMoveSentAt >= SEND_GAP_MS) {
        const dir = S.moveQueue.shift();
        if (!net || !DIRS[dir]) continue;
        S.lastMoveSentAt = now;
        try {
          net.sendInput({ type: 'move', dir });
        } catch {
          /* ignore */
        }
      }
      if (!S.moveQueue.length && S.confirmQueued) {
        S.confirmQueued = false;
        sendConfirm(now);
      }
    }

    function enqueueMove(dir) {
      if (!DIRS[dir] || !canAct()) return;
      if (S.pendingConfirm || S.confirmQueued) return;
      if (S.moveQueue.length >= MAX_QUEUED_MOVES) return;
      S.moveQueue.push(dir);
      // 队列空闲且冷却已过：立即发送（rAF 里同步冲刷）
      pumpInputs(perfNow());
      updateControls();
    }

    function sendConfirm(now) {
      if (!canAct() || S.pendingConfirm) return;
      S.moveQueue.length = 0;
      S.confirmQueued = false;
      S.pendingConfirm = true;
      S.pendingConfirmAt = now || perfNow();
      if (net) {
        try {
          net.sendInput({ type: 'confirm' });
        } catch {
          /* ignore */
        }
      }
      setMsg('已确认，等搭档也站对…', 'wait');
      updateLocks();
      updateControls();
      // 兜底：若很快收到快照/事件，会提前清除；否则 1 秒后放开按钮（服务端仍会拒绝重复确认）。
      later(() => {
        if (S.pendingConfirm && perfNow() - S.pendingConfirmAt >= 800) {
          S.pendingConfirm = false;
          updateLocks();
          updateControls();
        }
      }, 900);
    }

    function pressConfirm() {
      if (!canAct() || S.pendingConfirm || S.confirmQueued) return;
      if (S.moveQueue.length) {
        // 有还没走完的步子：等队列走完再确认（保证“站在新位置再锁定”）。
        S.confirmQueued = true;
        pumpInputs(perfNow());
        updateControls();
        setMsg('走完这一步就确认……', 'wait');
        return;
      }
      pumpInputs(perfNow());
      if (!S.moveQueue.length && S.confirmQueued) return; // pump 已发送
      sendConfirm(perfNow());
    }

    function onKeyDown(e) {
      if (S.destroyed) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;

      if (S.rulesOpen) {
        if (e.key === 'Escape' || e.code === 'Escape') {
          e.preventDefault();
          closeRules();
        } else if (e.key === 'Tab') {
          e.preventDefault();
          try {
            el.rulesClose.focus({ preventScroll: true });
          } catch {
            /* ignore */
          }
        }
        return;
      }

      // Season 2：深水规则浮层 / 难度简报 / 深水操作
      if (S.xRulesOpen) {
        if (e.key === 'Escape' || e.code === 'Escape') {
          e.preventDefault();
          closeXRules();
        }
        return;
      }
      if (S.briefing && !S.deep) {
        const bkey = e.key || '';
        const bcode = e.code || '';
        if (bkey === '1' || bcode === 'Digit1' || bcode === 'Numpad1') {
          e.preventDefault();
          chooseMode('standard');
        } else if (bkey === '2' || bcode === 'Digit2' || bcode === 'Numpad2') {
          e.preventDefault();
          chooseMode('long');
        } else if (bkey === '3' || bcode === 'Digit3' || bcode === 'Numpad3') {
          e.preventDefault();
          chooseMode('classic');
        }
        return; // 简报期间不响应移动 / 确认
      }
      if (S.deep) {
        const dTarget = e.target;
        const dTag = dTarget && dTarget.tagName ? String(dTarget.tagName).toUpperCase() : '';
        if (dTag === 'INPUT' || dTag === 'TEXTAREA' || dTag === 'SELECT' || (dTarget && dTarget.isContentEditable)) return;
        const dOnButton = !!(dTarget && typeof dTarget.closest === 'function' && dTarget.closest('button'));
        const dCode = e.code || '';
        const dKey = e.key || '';
        const dEnter = dCode === 'Enter' || dCode === 'NumpadEnter' || dKey === 'Enter';
        const dSpace = dCode === 'Space' || dKey === ' ' || dKey === 'Spacebar';
        if (dOnButton && (dEnter || dSpace)) return; // 按钮原生行为
        let dDir = null;
        if (dCode === 'KeyW' || dKey === 'w' || dKey === 'W') dDir = 'up';
        else if (dCode === 'KeyS' || dKey === 's' || dKey === 'S') dDir = 'down';
        else if (dCode === 'KeyA' || dKey === 'a' || dKey === 'A') dDir = 'left';
        else if (dCode === 'KeyD' || dKey === 'd' || dKey === 'D') dDir = 'right';
        else if (dCode === 'ArrowUp' || dKey === 'ArrowUp') dDir = 'up';
        else if (dCode === 'ArrowDown' || dKey === 'ArrowDown') dDir = 'down';
        else if (dCode === 'ArrowLeft' || dKey === 'ArrowLeft') dDir = 'left';
        else if (dCode === 'ArrowRight' || dKey === 'ArrowRight') dDir = 'right';
        if (dDir) {
          if (S.xPhase === 'playing' || !S.xHasState) e.preventDefault();
          if (e.repeat) return;
          xEnqueueMove(dDir);
          return;
        }
        if (dEnter || dSpace) {
          e.preventDefault();
          if (e.repeat) return;
          if (S.xHasState && S.xPhase === 'playing') xConfirm();
          return;
        }
        if (dCode === 'KeyQ' || dKey === 'q' || dKey === 'Q') {
          e.preventDefault();
          if (!e.repeat) xSkill('swap');
          return;
        }
        if (dCode === 'KeyE' || dKey === 'e' || dKey === 'E') {
          e.preventDefault();
          if (!e.repeat) xSkill('freeze');
          return;
        }
        return;
      }

      const target = e.target;
      const tag = target && target.tagName ? String(target.tagName).toUpperCase() : '';
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (target && target.isContentEditable)) return;
      const onButton = !!(target && typeof target.closest === 'function' && target.closest('button'));
      const code = e.code || '';
      const key = e.key || '';
      const isEnter = code === 'Enter' || code === 'NumpadEnter' || key === 'Enter';
      const isSpace = code === 'Space' || key === ' ' || key === 'Spacebar';

      // 焦点在按钮上时，Enter / 空格交给按钮原生行为（D-pad / 规则 / 确认按钮都可键盘操作）。
      if (onButton && (isEnter || isSpace)) return;

      let dir = null;
      if (code === 'KeyW' || key === 'w' || key === 'W') dir = 'up';
      else if (code === 'KeyS' || key === 's' || key === 'S') dir = 'down';
      else if (code === 'KeyA' || key === 'a' || key === 'A') dir = 'left';
      else if (code === 'KeyD' || key === 'd' || key === 'D') dir = 'right';
      else if (code === 'ArrowUp' || key === 'ArrowUp') dir = 'up';
      else if (code === 'ArrowDown' || key === 'ArrowDown') dir = 'down';
      else if (code === 'ArrowLeft' || key === 'ArrowLeft') dir = 'left';
      else if (code === 'ArrowRight' || key === 'ArrowRight') dir = 'right';

      if (dir) {
        if (S.phase === 'playing' || !S.hasState) e.preventDefault();
        if (e.repeat) return;
        enqueueMove(dir);
        return;
      }

      if (isEnter || isSpace) {
        e.preventDefault();
        if (e.repeat) return;
        if (S.hasState && S.phase === 'playing') pressConfirm();
      }
    }

    function bindPress(node, fn) {
      if (!node) return;
      let lastPointerAt = -1e9;
      node.addEventListener('pointerdown', (e) => {
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        lastPointerAt = perfNow();
        e.preventDefault();
        fn();
      });
      node.addEventListener('click', (e) => {
        // 键盘 / 读屏 / 程序触发的 click 没有 pointerdown，detail 通常为 0
        if (e.detail === 0 || perfNow() - lastPointerAt > 900) {
          e.preventDefault();
          fn();
        }
      });
    }

    for (const btn of el.dpadButtons) {
      bindPress(btn, () => enqueueMove(btn.dataset.dir));
    }
    bindPress(el.confirm, () => pressConfirm());
    el.rulesBtn.addEventListener('click', () => openRules());
    el.rulesClose.addEventListener('click', () => closeRules());
    const rulesScrim = root.querySelector('.eg__rules-scrim');
    if (rulesScrim) rulesScrim.addEventListener('click', () => closeRules());

    function onContextMenu(e) {
      // 长按方向键 / 确认时不要弹出系统菜单
      if (e.target && typeof e.target.closest === 'function' && e.target.closest('.eg__controls, .eg__rules-btn')) {
        e.preventDefault();
      }
    }
    root.addEventListener('contextmenu', onContextMenu);

    /* =====================================================================
     * 7. 规则浮层
     * ===================================================================== */
    function openRules() {
      if (S.rulesOpen || S.destroyed) return;
      S.rulesOpen = true;
      el.rules.hidden = false;
      try {
        el.shell.inert = true;
      } catch {
        /* ignore */
      }
      el.rulesBtn.setAttribute('aria-expanded', 'true');
      stopFlash();
      updateControls();
      sfx('ui-open', { gain: 0.6 });
      later(() => {
        try {
          el.rulesClose.focus({ preventScroll: true });
        } catch {
          /* ignore */
        }
      }, 40);
    }

    function closeRules() {
      if (!S.rulesOpen) return;
      S.rulesOpen = false;
      el.rules.hidden = true;
      try {
        el.shell.inert = false;
      } catch {
        /* ignore */
      }
      el.rulesBtn.setAttribute('aria-expanded', 'false');
      updateControls();
      sfx('ui-close', { gain: 0.6 });
      try {
        el.rulesBtn.blur();
        root.focus({ preventScroll: true });
      } catch {
        /* ignore */
      }
    }

    /* =====================================================================
     * 8. 布局（宽屏两栏 / 竖屏单栏；按可用空间计算灯阵边长）
     * ===================================================================== */
    function layout() {
      if (S.destroyed || !root.isConnected) return;
      const w = root.clientWidth;
      const h = root.clientHeight;
      if (!w || !h) return;
      // 宽屏 / 横屏（手机横屏、桌面小窗口）走两栏；竖屏（手机竖屏、平板竖屏）走单栏。
      // 条件按阶段容器实际尺寸判断，而不是视口：底部 64px 游戏栏已扣掉。
      const wide = (w >= 520 && w / h >= 1.15) || (w >= 680 && w / h >= 1.05);
      root.classList.toggle('eg--wide', wide);
      root.classList.toggle('eg--narrow', !wide);
      root.classList.toggle('eg--short', h < 620 || w < 380);
      S.wide = wide;

      // 等一帧让 CSS grid 生效后再量舞台可用区域。
      if (S.layoutRaf) cancelAnimationFrame(S.layoutRaf);
      S.layoutRaf = requestAnimationFrame(() => {
        S.layoutRaf = 0;
        if (S.destroyed || !root.isConnected) return;
        const sw = el.stage.clientWidth;
        const sh = el.stage.clientHeight;
        if (!sw || !sh) return;
        const legendH = wide && el.legend ? el.legend.offsetHeight + 8 : 0;
        const inset = 6;
        let board = Math.floor(Math.min(sw - inset * 2, sh - legendH - inset * 2));
        if (!Number.isFinite(board) || board < 120) board = Math.max(120, Math.floor(Math.min(sw, sh)));
        board = Math.min(board, 780);
        S.boardSize = board;
        root.style.setProperty('--board', `${board}px`);
        // 量到新尺寸后再放棋子（不要动画）；同时把反馈横幅锚到灯阵上沿，避免窄屏时盖住线索卡。
        requestAnimationFrame(() => {
          if (S.destroyed) return;
          placeTokens(true);
          updateControls();
          if (S.deep) {
            placeDeepTokens(true);
            updateDeepUi();
          }
          try {
            const sr = el.stage.getBoundingClientRect();
            const rr = root.getBoundingClientRect();
            root.style.setProperty('--flash-top', `${Math.round(sr.top - rr.top + 8)}px`);
          } catch {
            /* ignore */
          }
        });
      });
    }

    function onWindowResize() {
      layout();
    }

    function onVisibility() {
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
     * 8.5 Season 2「深水回响」表现层（briefing / 6×6 / 回响 / 特殊砖 / 角色互换 / 技能）
     * ===================================================================== */
    const xel = {
      wrap: q('#egx'),
      round: q('[data-x-round]'),
      pips: Array.from(root.querySelectorAll('[data-x-pip]')),
      time: q('[data-x-time]'),
      bar: q('[data-x-bar]'),
      timer: q('[data-x-timer]'),
      freeze: q('[data-x-freeze]'),
      modeName: q('[data-x-mode-name]'),
      rulesBtn: q('[data-x-rules-btn]'),
      board: q('[data-x-board]'),
      tiles: Array.from(root.querySelectorAll('.egx-tile')),
      tokensWrap: q('.egx__tokens'),
      tokens: [q('[data-x-token="0"]'), q('[data-x-token="1"]')],
      fx: q('[data-x-fx]'),
      clue: q('[data-x-clue]'),
      clueVis: q('[data-x-clue-vis]'),
      clueKind: q('[data-x-clue-kind]'),
      clueVal: q('[data-x-clue-val]'),
      clueOther: q('[data-x-clue-other]'),
      echoWrap: q('[data-x-echo-wrap]'),
      echo: q('[data-x-echo]'),
      energy: q('[data-x-energy]'),
      energyPips: Array.from(root.querySelectorAll('[data-x-energy-pips] i')),
      skills: { swap: q('[data-x-skill="swap"]'), freeze: q('[data-x-skill="freeze"]') },
      roles: q('[data-x-roles]'),
      lockEls: [q('[data-x-lock="0"]'), q('[data-x-lock="1"]')],
      lockStates: [q('[data-x-lock-state="0"]'), q('[data-x-lock-state="1"]')],
      msg: q('[data-x-msg]'),
      dpadBtns: Array.from(root.querySelectorAll('[data-x-dir]')),
      confirmBtn: q('[data-x-confirm]'),
      confirmMain: q('[data-x-confirm-main]'),
      flash: q('[data-x-flash]'),
      flashTitle: q('[data-x-flash-title]'),
      flashSub: q('[data-x-flash-sub]'),
      brief: q('#egx-brief'),
      briefBtns: Array.from(root.querySelectorAll('[data-x-mode]')),
      briefAuto: q('[data-x-brief-auto]'),
      rules: q('#egx-rules'),
      rulesClosers: Array.from(root.querySelectorAll('[data-x-rules-close]')),
    };

    function xPatternIcon(pi) {
      const def = X_PATTERNS[pi] || X_PATTERNS[0];
      const shape = PATTERN_SHAPES[def.key] || PATTERN_SHAPES.ring;
      return `<svg class="egx-pat" viewBox="0 0 48 48" aria-hidden="true" focusable="false"><g class="egx-pat__ink">${shape}</g><g class="egx-pat__fill">${shape}</g></svg>`;
    }

    function xMsg(text, tone = 'info') {
      S.xMsgText = text;
      S.xMsgTone = tone;
      if (xel.msg) {
        xel.msg.textContent = text;
        xel.msg.dataset.tone = tone;
      }
    }

    function xFlash(title, sub, tone = 'info', ms = 1000) {
      if (S.destroyed || !xel.flash) return;
      if (S.xFlashTimer) {
        clearTimeout(S.xFlashTimer);
        S.xFlashTimer = null;
      }
      xel.flashTitle.textContent = title || '';
      xel.flashSub.textContent = sub || '';
      xel.flash.className = `egx__flash egx__flash--${tone} is-on`;
      S.xFlashTimer = setTimeout(() => {
        S.xFlashTimer = null;
        if (!S.destroyed && xel.flash) xel.flash.classList.remove('is-on');
      }, Math.max(300, ms));
    }

    function xBurst(tileIndex) {
      if (!S.xBoardReady || !Number.isInteger(tileIndex) || tileIndex < 0 || tileIndex >= X_TILE_COUNT) return;
      const tile = xel.tiles[tileIndex];
      if (!tile || !xel.fx) return;
      const w = tile.offsetWidth || 40;
      const cx = tile.offsetLeft + w / 2;
      const cy = tile.offsetTop + tile.offsetHeight / 2;
      const burst = document.createElement('span');
      burst.className = 'egx-burst';
      burst.style.transform = `translate(${cx}px, ${cy}px)`;
      burst.style.setProperty('--grow', String(Math.max(2, Math.round((w * 3) / 14))));
      burst.innerHTML = '<i></i>';
      xel.fx.appendChild(burst);
      tile.classList.remove('is-burst');
      void tile.offsetWidth;
      tile.classList.add('is-burst');
      later(() => {
        burst.remove();
        tile.classList.remove('is-burst');
      }, 900);
    }

    function renderDeepBoard() {
      if (!Array.isArray(S.xTiles)) return;
      const specials = S.xSpecial || { wild: -1, warps: [], seals: [] };
      for (let i = 0; i < X_TILE_COUNT; i += 1) {
        const node = xel.tiles[i];
        if (!node) continue;
        const code = S.xTiles[i];
        const ci = Math.floor(code / 6);
        const rem = code % 6;
        const pi = Math.floor(rem / 2);
        const ei = rem % 2;
        const color = X_COLORS[ci] || X_COLORS[0];
        const pat = X_PATTERNS[pi] || X_PATTERNS[0];
        const echo = X_ECHOES[ei] || X_ECHOES[0];
        let special = '';
        if (i === specials.wild) special = 'wild';
        else if (specials.warps.includes(i)) special = 'warp';
        else if (specials.seals.includes(i)) special = 'seal';
        node.className = `egx-tile egx-tile--${color.key}${special ? ` egx-tile--${special}` : ''}`;
        node.dataset.color = String(ci);
        node.dataset.pattern = String(pi);
        node.dataset.echo = String(ei);
        node.dataset.special = special;
        node.dataset.code = String(code);
        const specialLabel =
          special === 'wild'
            ? '星辉万能位（万能命中）'
            : special === 'warp'
              ? '跃迁砖（踩上会传送到另一块）'
              : special === 'seal'
                ? '封印砖（不可进入）'
                : '';
        node.setAttribute(
          'aria-label',
          specialLabel || `第 ${Math.floor(i / 6) + 1} 行第 ${(i % 6) + 1} 列：${color.name}，${pat.name}，${echo.name}`,
        );
        const badge = special === 'wild' ? '✦' : special === 'warp' ? '⇄' : special === 'seal' ? '封' : '';
        node.innerHTML = `<span class="egx-tile__shine" aria-hidden="true"></span><span class="egx-tile__pat" aria-hidden="true">${xPatternIcon(pi)}</span><span class="egx-tile__echo egx-tile__echo--${echo.key}" aria-hidden="true">${echo.key === 'high' ? '高' : '低'}</span>${badge ? `<span class="egx-tile__badge" aria-hidden="true">${badge}</span>` : ''}<span class="egx-tile__lit" aria-hidden="true">✦</span>`;
      }
      S.xBoardReady = true;
      S.xPlacedOnce = false;
      placeDeepTokens(true);
    }

    function placeDeepTokens(immediate = false) {
      if (!S.xBoardReady || !xel.board) return;
      let tileW = 0;
      for (let i = 0; i < xel.tiles.length; i += 1) {
        if (xel.tiles[i].offsetWidth) {
          tileW = xel.tiles[i].offsetWidth;
          break;
        }
      }
      if (!tileW) return;
      const tok = Math.max(14, Math.round(tileW * 0.52));
      const same = S.xPos[0][0] === S.xPos[1][0] && S.xPos[0][1] === S.xPos[1][1];
      for (const slot of [0, 1]) {
        const idx = S.xPos[slot][0] * X_GRID + S.xPos[slot][1];
        const tile = xel.tiles[idx];
        const token = xel.tokens[slot];
        if (!tile || !token) continue;
        const cx = tile.offsetLeft + tile.offsetWidth / 2;
        const cy = tile.offsetTop + tile.offsetHeight / 2;
        const ox = same ? (slot === 0 ? -1 : 1) * (tile.offsetWidth * 0.24) : 0;
        token.style.width = `${tok}px`;
        token.style.height = `${tok}px`;
        const x = Math.round((cx + ox - tok / 2) * 10) / 10;
        const y = Math.round((cy - tok / 2) * 10) / 10;
        if (immediate) token.style.transition = 'none';
        token.style.transform = `translate3d(${x}px, ${y}px, 0)`;
        if (immediate) {
          void token.offsetWidth;
          token.style.transition = '';
        }
      }
      if (xel.tokensWrap) xel.tokensWrap.classList.add('is-ready');
    }

    function refreshDeepTimer(now) {
      if (!S.xHasState) return;
      const cap = S.xTotalMs || 200000;
      let live = S.xRemainingMs;
      const frozen = S.xFreezeRemainingMs > 0 && S.xPhase === 'playing';
      if (S.xPhase === 'playing' && !frozen) live = Math.max(0, S.xRemainingMs - (now - S.xRemainingAt));
      const ms = clamp(live, 0, cap);
      if (xel.time) {
        const text = clockText(ms);
        if (text !== S.xLastClockText) {
          S.xLastClockText = text;
          xel.time.textContent = text;
        }
      }
      if (xel.bar) xel.bar.style.transform = `scaleX(${clamp(ms / cap, 0, 1).toFixed(4)})`;
      if (xel.freeze) {
        xel.freeze.hidden = !frozen;
        if (frozen) xel.freeze.textContent = `定格中 ${Math.ceil(S.xFreezeRemainingMs / 1000)}s`;
      }
      const playing = S.xPhase === 'playing';
      const low = playing && ms <= 30000;
      const crit = playing && ms <= 10000;
      root.classList.toggle('egx-is-low', low);
      root.classList.toggle('egx-is-critical', crit);
    }

    function updateDeepUi() {
      if (!S.deep && !S.xHasState) return;
      if (xel.modeName) xel.modeName.textContent = S.xModeName || '深水回响';
      if (xel.round) xel.round.textContent = `${Math.min(S.xRound, S.xTotalRounds)} / ${S.xTotalRounds}`;
      const playing = S.xPhase === 'playing';
      const litCount = S.xLit.length;
      for (let i = 0; i < xel.pips.length; i += 1) {
        const pip = xel.pips[i];
        const show = i < S.xTotalRounds;
        pip.hidden = !show;
        pip.classList.toggle('is-lit', i < litCount);
        pip.classList.toggle('is-current', playing && i === litCount && litCount < S.xTotalRounds);
        pip.classList.toggle('is-failed', !playing && S.overFailed && i === litCount);
      }
      if (xel.energy) xel.energy.textContent = `${S.xEnergy} / ${S.xEnergyMax}`;
      for (let i = 0; i < xel.energyPips.length; i += 1) {
        xel.energyPips[i].hidden = i >= S.xEnergyMax;
        xel.energyPips[i].classList.toggle('is-on', i < S.xEnergy);
      }
      const mineLocked = playing && !!S.xLocked[mySlot];
      const otherLocked = playing && !!S.xLocked[otherSlot];
      const canSkillBase = playing && !mineLocked && S.xEnergy >= 1 && !S.xPendingConfirm && !S.xRulesOpen;
      const sameCell = S.xPos[0][0] === S.xPos[1][0] && S.xPos[0][1] === S.xPos[1][1];
      const canSwap = canSkillBase && !S.xLocked[0] && !S.xLocked[1] && !sameCell;
      const canFreeze = canSkillBase && S.xFreezeRemainingMs <= 0;
      if (xel.skills.swap) {
        xel.skills.swap.disabled = !canSwap;
        xel.skills.swap.classList.toggle('is-ready', canSwap);
      }
      if (xel.skills.freeze) {
        xel.skills.freeze.disabled = !canFreeze;
        xel.skills.freeze.classList.toggle('is-ready', canFreeze);
      }
      // 角色
      if (xel.roles) {
        const kindText = (k) => (k === 'pattern' ? '图案' : '颜色');
        xel.roles.replaceChildren();
        const line = document.createElement('p');
        line.className = 'egx__roles-line';
        line.textContent = `你（P${mySlot + 1}）看${kindText(S.xRoles[mySlot])} · 搭档看${kindText(S.xRoles[otherSlot])}`;
        const tag = document.createElement('b');
        tag.className = `egx__roles-swap${S.xRoleSwapped ? '' : ' is-off'}`;
        tag.textContent = S.xRoleSwapped ? `第 ${S.xSwapRound} 回合起 · 线索已互换` : `第 ${S.xSwapRound} 回合起两人互换线索`;
        xel.roles.append(line, tag);
      }
      // 回响（公开）
      if (xel.echo) xel.echo.textContent = S.xEchoHint ? S.xEchoHint.label : '—';
      if (xel.echoWrap) xel.echoWrap.dataset.echo = S.xEchoHint ? X_ECHOES[S.xEchoHint.value].key : '';
      // 私密线索
      const clue = S.xClue;
      if (xel.clueKind) xel.clueKind.textContent = clue ? (clue.kind === 'pattern' ? '图案' : '颜色') : roleText(mySlot === 0 ? 'color' : 'pattern');
      if (xel.clueOther) xel.clueOther.textContent = clue ? (clue.kind === 'pattern' ? '颜色' : '图案') : roleText(mySlot === 0 ? 'pattern' : 'color');
      if (xel.clueVal) xel.clueVal.textContent = clue ? clue.label : '等待线索';
      if (xel.clueVis) {
        if (!clue) {
          xel.clueVis.innerHTML = '<span class="egx__clue-q" aria-hidden="true">?</span>';
        } else if (clue.kind === 'color') {
          const c = X_COLORS[clue.value] || X_COLORS[0];
          xel.clueVis.innerHTML = `<span class="egx__swatch" aria-hidden="true" style="--ca:${c.light};--cb:${c.base};--cc:${c.dark};--cg:${c.glow}"></span>`;
        } else {
          xel.clueVis.innerHTML = xPatternIcon(clue.value);
        }
      }
      if (xel.clue) {
        xel.clue.dataset.kind = clue ? clue.kind : '';
        xel.clue.dataset.value = clue ? String(clue.value) : '';
        xel.clue.dataset.label = clue ? clue.label : '';
        xel.clue.classList.toggle('is-waiting', !clue);
      }
      // 锁定 / 操作
      for (let s = 0; s < 2; s += 1) {
        const locked = playing && !!S.xLocked[s];
        const pending = s === mySlot && S.xPendingConfirm && playing;
        if (xel.lockEls[s]) xel.lockEls[s].classList.toggle('is-on', locked || pending);
        if (xel.lockStates[s]) {
          xel.lockStates[s].textContent = S.xPhase === 'over' ? '本局结束' : locked ? '已锁定' : pending ? '确认中…' : '移动中';
        }
      }
      const canMove = playing && !mineLocked && !S.xPendingConfirm && !S.xRulesOpen && !S.briefing;
      for (const b of xel.dpadBtns) b.disabled = !canMove;
      if (xel.confirmBtn) {
        xel.confirmBtn.disabled = !playing || mineLocked || S.xPendingConfirm || S.xRulesOpen || S.briefing;
        xel.confirmBtn.classList.toggle('is-locked', mineLocked);
        xel.confirmBtn.classList.toggle('is-urgent', playing && !mineLocked && otherLocked && !S.xPendingConfirm);
      }
      if (xel.confirmMain) xel.confirmMain.textContent = S.xPhase === 'over' ? '本局结束' : mineLocked ? '已锁定' : S.xPendingConfirm ? '已确认' : '确认';
      // 灯砖点亮 / 棋子
      if (S.xBoardReady) {
        const set = new Set(S.xLit);
        for (let i = 0; i < xel.tiles.length; i += 1) xel.tiles[i].classList.toggle('is-lit', set.has(i));
      }
      const posKey = `${S.xPos[0].join(',')}|${S.xPos[1].join(',')}|${S.xLocked.join(',')}`;
      if (posKey !== S.xPosKey || !S.xPlacedOnce) {
        S.xPosKey = posKey;
        placeDeepTokens(!S.xPlacedOnce);
        S.xPlacedOnce = true;
      }
      for (let s = 0; s < 2; s += 1) {
        if (xel.tokens[s]) xel.tokens[s].classList.toggle('is-locked', playing && !!S.xLocked[s]);
      }
      refreshDeepTimer(perfNow());
    }

    function applyDeepSnapshot(snap) {
      const now = perfNow();
      const first = !S.xHasState;
      const prevRound = S.xRound;
      const prevPhase = S.xPhase;
      if (!S.deep) {
        S.deep = true;
        S.briefing = false;
        root.classList.add('is-deep');
        root.dataset.mode = 'deep';
        S.moveQueue.length = 0;
        S.confirmQueued = false;
        S.pendingConfirm = false;
        S.xMoveQueue.length = 0;
        S.xPendingConfirm = false;
        hideBriefing();
      }
      S.xPhase = snap.phase === 'over' ? 'over' : 'playing';
      if (Number.isFinite(snap.totalRounds)) S.xTotalRounds = clampInt(snap.totalRounds, 1, 8);
      if (Number.isFinite(snap.round)) S.xRound = clampInt(snap.round, 1, S.xTotalRounds);
      if (Number.isFinite(snap.remainingMs)) {
        S.xRemainingMs = Math.max(0, snap.remainingMs);
        S.xRemainingAt = now;
      }
      if (Number.isFinite(snap.elapsedMs)) S.xElapsedMs = Math.max(0, snap.elapsedMs);
      if (Number.isFinite(snap.errors)) S.xErrors = Math.max(0, Math.round(snap.errors));
      if (Array.isArray(snap.lit)) {
        S.xLit = snap.lit
          .filter((v) => Number.isInteger(v) && v >= 0 && v < X_TILE_COUNT)
          .filter((v, i, a) => a.indexOf(v) === i)
          .slice(0, S.xTotalRounds);
      }
      if (Array.isArray(snap.pos) && snap.pos.length >= 2) {
        for (let s = 0; s < 2; s += 1) {
          const p = snap.pos[s];
          if (Array.isArray(p) && p.length >= 2 && Number.isInteger(p[0]) && Number.isInteger(p[1]) && p[0] >= 0 && p[0] < X_GRID && p[1] >= 0 && p[1] < X_GRID) {
            S.xPos[s] = [p[0], p[1]];
          }
        }
      }
      S.xLocked = Array.isArray(snap.locked) ? [!!snap.locked[0], !!snap.locked[1]] : [false, false];
      if (
        Array.isArray(snap.tiles) &&
        snap.tiles.length === X_TILE_COUNT &&
        snap.tiles.every((v) => Number.isInteger(v) && v >= 0 && v < X_TILE_COUNT)
      ) {
        const key = snap.tiles.join(',');
        if (S.xTilesKey !== key || !S.xBoardReady) {
          S.xTiles = snap.tiles.slice();
          S.xTilesKey = key;
          renderDeepBoard();
        }
      }
      if (snap.echoHint && typeof snap.echoHint === 'object') {
        const v = Number.isInteger(snap.echoHint.value) && snap.echoHint.value >= 0 && snap.echoHint.value < X_ECHOES.length ? snap.echoHint.value : 0;
        S.xEchoHint = {
          value: v,
          label: typeof snap.echoHint.label === 'string' && snap.echoHint.label ? snap.echoHint.label : X_ECHOES[v].name,
        };
      }
      if (snap.special && typeof snap.special === 'object') {
        S.xSpecial = {
          wild: Number.isInteger(snap.special.wild) && snap.special.wild >= 0 && snap.special.wild < X_TILE_COUNT ? snap.special.wild : -1,
          warps: Array.isArray(snap.special.warps) ? snap.special.warps.filter((v) => Number.isInteger(v) && v >= 0 && v < X_TILE_COUNT).slice(0, 2) : [],
          seals: Array.isArray(snap.special.seals) ? snap.special.seals.filter((v) => Number.isInteger(v) && v >= 0 && v < X_TILE_COUNT).slice(0, 2) : [],
        };
      }
      if (Number.isFinite(snap.energy)) S.xEnergy = clampInt(snap.energy, 0, 5);
      if (Number.isFinite(snap.energyMax)) S.xEnergyMax = clampInt(snap.energyMax, 1, 5);
      if (Number.isFinite(snap.freezeRemainingMs)) S.xFreezeRemainingMs = Math.max(0, snap.freezeRemainingMs);
      if (Number.isFinite(snap.freezeMs)) S.xFreezeMs = Math.max(0, snap.freezeMs);
      if (typeof snap.roleSwapped === 'boolean') S.xRoleSwapped = snap.roleSwapped;
      if (Number.isFinite(snap.swapRound)) S.xSwapRound = snap.swapRound;
      if (Array.isArray(snap.roles)) {
        S.xRoles = [snap.roles[0] === 'pattern' ? 'pattern' : 'color', snap.roles[1] === 'pattern' ? 'pattern' : 'color'];
      }
      if (typeof snap.length === 'string') {
        S.xLength = snap.length;
        S.xTotalMs = snap.length === 'long' ? 240000 : 200000;
      }
      if (typeof snap.modeName === 'string') S.xModeName = snap.modeName;
      // 私密线索（deep：颜色 0..5 / 图案 0..2）
      const clue = snap.clue && typeof snap.clue === 'object' ? snap.clue : null;
      let clueOk = false;
      let label = '';
      if (clue && (clue.kind === 'color' || clue.kind === 'pattern') && Number.isInteger(clue.value)) {
        if (clue.kind === 'color' && clue.value >= 0 && clue.value < X_COLORS.length) clueOk = true;
        if (clue.kind === 'pattern' && clue.value >= 0 && clue.value < X_PATTERNS.length) clueOk = true;
      }
      if (clueOk) {
        label =
          typeof clue.label === 'string' && clue.label.trim()
            ? clue.label.trim()
            : clue.kind === 'color'
              ? X_COLORS[clue.value].name
              : X_PATTERNS[clue.value].name;
        S.xClue = { kind: clue.kind, value: clue.value, label };
        S.xClueKey = `${S.xRound}:${clue.kind}:${clue.value}:${label}`;
      } else if (first) {
        S.xClue = null;
        S.xClueKey = null;
      }
      if (S.xPendingConfirm && (S.xLocked[mySlot] || S.xPhase === 'over')) S.xPendingConfirm = false;
      S.xHasState = true;
      const roundChanged = !first && S.xRound !== prevRound;
      if (roundChanged || (S.xPhase === 'over' && prevPhase !== 'over')) {
        S.xMoveQueue.length = 0;
        S.xPendingConfirm = false;
        S.xConfirmQueued = false;
      }
      updateDeepUi();
      if (first) xMsg('和搭档对一下颜色、图案、回响。', 'info');
      else if (roundChanged) xMsg(`第 ${S.xRound} 回合 · 新线索到手，快和搭档对一下！`, 'info');
      root.dataset.phase = S.xPhase;
      root.dataset.mode = 'deep';
      publishDebug();
      requestAnimationFrame(() => {
        if (S.destroyed || !S.deep) return;
        placeDeepTokens(true);
        updateDeepUi();
      });
    }

    function onDeepState(snap) {
      applyDeepSnapshot(snap);
    }

    function handleModeEvent(evt) {
      if (evt.mode === 'deep') {
        if (!S.deep) {
          S.deep = true;
          S.briefing = false;
          root.classList.add('is-deep');
          root.dataset.mode = 'deep';
          S.xPhase = 'playing';
          S.xHasState = true;
          if (Number.isFinite(evt.totalRounds)) S.xTotalRounds = clampInt(evt.totalRounds, 1, 8);
          if (Number.isFinite(evt.totalMs)) S.xTotalMs = evt.totalMs;
          if (typeof evt.name === 'string') S.xModeName = evt.name;
          if (typeof evt.length === 'string') S.xLength = evt.length;
          if (Number.isFinite(evt.energy)) S.xEnergy = clampInt(evt.energy, 0, 5);
          if (Number.isFinite(evt.energyMax)) S.xEnergyMax = clampInt(evt.energyMax, 1, 5);
          S.xRound = 1;
          S.xLit = [];
          S.xLocked = [false, false];
          S.xPendingConfirm = false;
          S.xMoveQueue.length = 0;
          hideBriefing();
          updateDeepUi();
        } else {
          if (Number.isFinite(evt.totalMs)) S.xTotalMs = evt.totalMs;
          if (typeof evt.name === 'string') S.xModeName = evt.name;
          if (typeof evt.length === 'string') S.xLength = evt.length;
        }
        root.dataset.mode = 'deep';
      } else if (evt.mode === 'classic') {
        if (S.deep) {
          S.deep = false;
          S.xHasState = false;
          root.classList.remove('is-deep');
        }
        S.briefing = false;
        hideBriefing();
        root.dataset.mode = 'classic';
      }
    }

    function onDeepEvent(evt) {
      const type = evt.type;
      const round = Number.isFinite(evt.round) ? clampInt(evt.round, 1, S.xTotalRounds) : S.xRound;
      if (type === 'round-start') {
        S.xPendingConfirm = false;
        if (round > 1) {
          xMsg(`第 ${round} 回合 · 新线索到手，快和搭档对一下！`, 'info');
          sfx('ui-open', { gain: 0.34, rate: 1.08 });
        }
        updateDeepUi();
      } else if (type === 'lock') {
        const slot = evt.slot === 1 ? 1 : 0;
        S.xLocked[slot] = true;
        if (slot === mySlot) S.xPendingConfirm = false;
        sfx(slot === mySlot ? 'ui-ready' : 'ui-click', {
          gain: slot === mySlot ? 0.34 : 0.62,
          rate: slot === mySlot ? 1 : 0.92,
          pan: slot === 0 ? -0.35 : 0.35,
        });
        if (S.xPhase === 'playing') {
          xMsg(slot === mySlot ? '你已锁定，等搭档确认…' : '搭档已锁定，就差你了！', slot === mySlot ? 'wait' : 'info');
        }
        updateDeepUi();
      } else if (type === 'round-clear') {
        const tile = Number.isInteger(evt.tile) ? evt.tile : -1;
        const nextRound = Number.isInteger(evt.nextRound) ? evt.nextRound : null;
        S.xPendingConfirm = false;
        S.xMoveQueue.length = 0;
        if (tile >= 0 && !S.xLit.includes(tile)) S.xLit.push(tile);
        if (Number.isFinite(evt.energy)) S.xEnergy = clampInt(evt.energy, 0, 5);
        sfx('goal', { gain: 0.58 });
        sfx('perfect', { gain: 0.4, delay: 0.09 });
        if (tile >= 0) xBurst(tile);
        const bonus = evt.wild ? '星辉万能位命中！' : evt.sync ? '同步共鸣 · 能量 +2' : '能量 +1';
        xFlash('对上啦！', nextRound ? `第 ${nextRound} 回合 · ${bonus}` : `灯阵全亮 · ${bonus}`, 'good', 1100);
        xMsg(nextRound ? `第 ${nextRound} 回合 · 新线索到手，快和搭档对一下！` : '灯阵全亮！', 'good');
        announceSr(`对上啦，第 ${round} 块灯砖亮了。`);
        updateDeepUi();
      } else if (type === 'round-fail') {
        const penalty = Number.isFinite(evt.penaltyMs) ? Math.max(0, Math.round(evt.penaltyMs)) : 5000;
        S.xPendingConfirm = false;
        S.xMoveQueue.length = 0;
        S.xLocked = [false, false];
        sfx('fail', { gain: 0.72 });
        sfx('ui-error', { gain: 0.45, delay: 0.04 });
        xFlash(`-${Math.round(penalty / 1000)} 秒`, '没对上 · 双方解锁，再对一次线索', 'bad', 1300);
        xMsg('差一点！扣 5 秒，再和搭档核对一次线索。', 'bad');
        updateDeepUi();
      } else if (type === 'skill') {
        if (evt.skill === 'swap') {
          xFlash('换位！', '两人交换了位置', 'info', 850);
          sfx('whoosh', { gain: 0.5, rate: 1.2 });
        } else if (evt.skill === 'freeze') {
          S.xFreezeRemainingMs = Number.isFinite(evt.freezeMs) ? evt.freezeMs : 5000;
          xFlash('定格 5 秒！', '倒计时暂停 · 快对线索', 'info', 950);
          sfx('ui-open', { gain: 0.5, rate: 0.8 });
        }
        if (Number.isFinite(evt.energy)) S.xEnergy = clampInt(evt.energy, 0, 5);
        updateDeepUi();
      } else if (type === 'warp') {
        xFlash('跃迁！', '被传送到另一块跃迁砖', 'info', 750);
        sfx('whoosh', { gain: 0.55, rate: 1.35 });
      } else if (type === 'role-swap') {
        if (Array.isArray(evt.roles)) {
          S.xRoles = [evt.roles[0] === 'pattern' ? 'pattern' : 'color', evt.roles[1] === 'pattern' ? 'pattern' : 'color'];
        }
        S.xRoleSwapped = true;
        if (Number.isFinite(evt.round)) S.xRound = clampInt(evt.round, 1, S.xTotalRounds);
        xFlash('角色互换！', `第 ${S.xSwapRound} 回合起：P1 看图案 · P2 看颜色`, 'warn', 1400);
        sfx('ui-ready', { gain: 0.55, rate: 0.9 });
        updateDeepUi();
      } else if (type === 'cleared' || type === 'timeout') {
        S.xPendingConfirm = false;
        S.xMoveQueue.length = 0;
        updateDeepUi();
      }
      root.dataset.deepRound = String(S.xRound);
      root.dataset.deepEnergy = String(S.xEnergy);
      root.dataset.deepRole = S.xRoles[mySlot];
    }

    /* ---- 深水输入 ---- */
    function xCanAct() {
      return S.deep && S.xHasState && S.xPhase === 'playing' && !S.xLocked[mySlot] && !S.briefing && !S.xRulesOpen;
    }

    function xSendConfirm() {
      if (!xCanAct() || S.xPendingConfirm) return;
      S.xMoveQueue.length = 0;
      S.xConfirmQueued = false;
      S.xPendingConfirm = true;
      S.xPendingConfirmAt = perfNow();
      if (net) {
        try {
          net.sendInput({ type: 'confirm' });
        } catch {
          /* ignore */
        }
      }
      xMsg('已确认，等搭档也站对…', 'wait');
      updateDeepUi();
    }

    function pumpDeepInputs(now) {
      if (!S.deep) return;
      if (S.xPhase !== 'playing' || S.xLocked[mySlot] || S.xRulesOpen || S.briefing) {
        if (S.xMoveQueue.length || S.xPendingConfirm) {
          S.xMoveQueue.length = 0;
          S.xConfirmQueued = false;
          if (S.xPendingConfirm && now - S.xPendingConfirmAt > 800) S.xPendingConfirm = false;
        }
        return;
      }
      while (S.xMoveQueue.length && now - S.xLastMoveSentAt >= X_SEND_GAP_MS) {
        const dir = S.xMoveQueue.shift();
        if (!net || !DIRS[dir]) continue;
        S.xLastMoveSentAt = now;
        try {
          net.sendInput({ type: 'move', dir });
        } catch {
          /* ignore */
        }
      }
      if (!S.xMoveQueue.length && S.xConfirmQueued) {
        S.xConfirmQueued = false;
        xSendConfirm();
      }
      if (S.xPendingConfirm && now - S.xPendingConfirmAt > 900) {
        S.xPendingConfirm = false;
        updateDeepUi();
      }
    }

    function xEnqueueMove(dir) {
      if (!DIRS[dir] || !xCanAct()) return;
      if (S.xPendingConfirm || S.xConfirmQueued || S.xRulesOpen) return;
      if (S.xMoveQueue.length >= X_MAX_QUEUED) return;
      S.xMoveQueue.push(dir);
      pumpDeepInputs(perfNow());
      updateDeepUi();
    }

    function xConfirm() {
      if (!xCanAct() || S.xPendingConfirm || S.xConfirmQueued) return;
      if (S.xMoveQueue.length) {
        S.xConfirmQueued = true;
        pumpDeepInputs(perfNow());
        updateDeepUi();
        xMsg('走完这一步就确认……', 'wait');
        return;
      }
      pumpDeepInputs(perfNow());
      if (!S.xMoveQueue.length && S.xConfirmQueued) return;
      xSendConfirm();
    }

    function xSkill(name) {
      if (!xCanAct() || S.xPendingConfirm || S.xRulesOpen) return;
      if (name !== 'swap' && name !== 'freeze') return;
      if (S.xEnergy < 1) {
        xMsg('回响能量不足', 'warn');
        sfx('ui-error', { gain: 0.4 });
        return;
      }
      const sameCell = S.xPos[0][0] === S.xPos[1][0] && S.xPos[0][1] === S.xPos[1][1];
      if (name === 'swap' && (S.xLocked[0] || S.xLocked[1] || sameCell)) {
        xMsg(sameCell ? '两人在同一格，不用换位' : '锁定后不能换位', 'warn');
        sfx('ui-error', { gain: 0.4 });
        return;
      }
      if (name === 'freeze' && S.xFreezeRemainingMs > 0) {
        xMsg('已经在定格中', 'warn');
        return;
      }
      if (net) {
        try {
          net.sendInput({ type: 'skill', skill: name });
        } catch {
          /* ignore */
        }
      }
      xMsg(name === 'swap' ? '换位！' : '定格 5 秒！', 'info');
      sfx('ui-click', { gain: 0.5 });
    }

    /* ---- briefing（难度选择） ---- */
    function updateBriefingUi() {
      if (!xel.briefAuto) return;
      for (const b of xel.briefBtns) b.disabled = !!S.choiceSent;
      if (S.choiceSent) {
        xel.briefAuto.textContent = '正在进入…';
        S.xBriefLeft = -2;
        return;
      }
      const left = Math.max(0, Math.ceil((X_BRIEF_AUTO_MS - (perfNow() - S.briefAt)) / 1000));
      if (left !== S.xBriefLeft) {
        S.xBriefLeft = left;
        xel.briefAuto.textContent = left > 0 ? `${left} 秒后自动开始「标准回声」…` : '自动开始…';
      }
    }

    function showBriefing() {
      if (!xel.brief) return;
      if (!S.briefShown) {
        S.briefShown = true;
        S.briefAt = perfNow();
        S.choiceSent = false;
        S.choiceAt = 0;
        S.choiceTries = 0;
        S.lastChoice = null;
        S.xBriefLeft = -1;
      }
      xel.brief.hidden = false;
      root.classList.add('is-briefing');
      updateBriefingUi();
    }

    function hideBriefing() {
      S.briefing = false;
      S.briefShown = false;
      S.choiceSent = false;
      S.choiceAt = 0;
      S.choiceTries = 0;
      S.lastChoice = null;
      if (xel.brief) xel.brief.hidden = true;
      root.classList.remove('is-briefing');
    }

    function chooseMode(mode, length) {
      if (!S.briefing || S.deep || S.destroyed) return;
      if (S.choiceSent && perfNow() - S.choiceAt < 900) return;
      S.choiceSent = true;
      S.choiceAt = perfNow();
      S.choiceTries += 1;
      S.lastChoice = { mode: mode === 'classic' ? 'classic' : mode === 'long' ? 'long' : 'standard' };
      if (net) {
        try {
          if (S.lastChoice.mode === 'classic') net.sendInput({ type: 'mode', mode: 'classic' });
          else net.sendInput({ type: 'mode', mode: 'deep', length: S.lastChoice.mode });
        } catch {
          /* ignore */
        }
      }
      updateBriefingUi();
      sfx('ui-ready', { gain: 0.5 });
    }

    function openXRules() {
      if (S.xRulesOpen || S.destroyed || !xel.rules) return;
      S.xRulesOpen = true;
      xel.rules.hidden = false;
      updateDeepUi();
      sfx('ui-open', { gain: 0.6 });
    }

    function closeXRules() {
      if (!S.xRulesOpen) return;
      S.xRulesOpen = false;
      if (xel.rules) xel.rules.hidden = true;
      updateDeepUi();
      sfx('ui-close', { gain: 0.6 });
    }

    // 深水输入绑定（指针 / 触摸；键盘在 onKeyDown 统一处理）
    for (const btn of xel.dpadBtns) bindPress(btn, () => xEnqueueMove(btn.dataset.xDir));
    bindPress(xel.confirmBtn, () => xConfirm());
    if (xel.skills.swap) xel.skills.swap.addEventListener('click', () => xSkill('swap'));
    if (xel.skills.freeze) xel.skills.freeze.addEventListener('click', () => xSkill('freeze'));
    if (xel.rulesBtn) xel.rulesBtn.addEventListener('click', () => openXRules());
    for (const b of xel.rulesClosers) b.addEventListener('click', () => closeXRules());
    for (const b of xel.briefBtns) {
      b.addEventListener('click', () => {
        const mode = b.dataset.xMode;
        chooseMode(mode === 'classic' ? 'classic' : mode === 'long' ? 'long' : 'standard');
      });
    }

    /* =====================================================================
     * 9. 服务器回调
     * ===================================================================== */
    function applyTileState(snap) {
      if (!Array.isArray(snap.tiles) || snap.tiles.length !== TILE_COUNT || !snap.tiles.every(isTileCode)) return;
      const key = snap.tiles.join(',');
      if (S.tilesKey === key && S.boardReady) return;
      S.tiles = snap.tiles.slice();
      S.tilesKey = key;
      S.boardReady = true;
      renderBoard();
    }

    function onState(snap) {
      if (S.destroyed || !snap || typeof snap !== 'object') return;
      // Season 2：深水快照走独立表现层；classic 快照继续走 Season 1 逻辑
      if (snap.mode === 'deep') {
        onDeepState(snap);
        return;
      }
      if (S.deep) {
        S.deep = false;
        S.xHasState = false;
        root.classList.remove('is-deep');
        hideBriefing();
      }
      const now = perfNow();
      const first = !S.hasState;
      const prevRound = S.round;
      const prevPhase = S.phase;

      applyTileState(snap);

      if (snap.phase === 'playing' || snap.phase === 'over') S.phase = snap.phase;
      if (Number.isFinite(snap.totalRounds)) S.totalRounds = clampInt(snap.totalRounds, 1, 9);
      if (Number.isFinite(snap.round)) S.round = clampInt(snap.round, 1, S.totalRounds);

      if (Number.isFinite(snap.remainingMs)) {
        S.remainingMs = clamp(snap.remainingMs, 0, TOTAL_MS);
        S.remainingAt = now;
      }
      if (Number.isFinite(snap.elapsedMs)) S.elapsedMs = Math.max(0, snap.elapsedMs);
      if (Number.isFinite(snap.errors)) S.errors = Math.max(0, Math.round(snap.errors));
      if (Array.isArray(snap.lit)) {
        S.lit = snap.lit.filter(isTileCode).filter((v, i, a) => a.indexOf(v) === i).slice(0, S.totalRounds);
      }
      if (Array.isArray(snap.pos) && snap.pos.length >= 2) {
        for (let s = 0; s < 2; s += 1) {
          const p = snap.pos[s];
          if (Array.isArray(p) && p.length >= 2 && isCell(p[0]) && isCell(p[1])) S.pos[s] = [p[0], p[1]];
        }
      }
      if (Array.isArray(snap.locked)) {
        S.locked = [Boolean(snap.locked[0]), Boolean(snap.locked[1])];
      } else {
        S.locked = [false, false];
      }

      // 线索：只接受自己这一份；非法值不覆盖当前显示。
      const clue = snap.clue && typeof snap.clue === 'object' ? snap.clue : null;
      const clueOk =
        clue && (clue.kind === 'color' || clue.kind === 'pattern') && Number.isInteger(clue.value) && clue.value >= 0 && clue.value < 5;
      let nextClueKey = S.clueKey;
      if (clueOk) {
        const label = typeof clue.label === 'string' ? clue.label.trim() : '';
        nextClueKey = `${S.round}:${clue.kind}:${clue.value}:${label}`;
      } else if (first) {
        nextClueKey = `${S.round}:${mySlot === 0 ? 'color' : 'pattern'}:-1:`;
      }

      if (snap.you === 0 || snap.you === 1) {
        if (snap.you !== mySlot && !S.warnedYou) {
          S.warnedYou = true;
          console.warn('[echo-grid] snapshot "you" 与本机 mySlot 不一致，仍以本机座位渲染');
        }
      }

      S.hasState = true;
      const roundChanged = !first && S.round !== prevRound;

      if (roundChanged || (S.phase === 'over' && prevPhase !== 'over')) {
        resetInputIntent();
      }

      // 线索第一次出现 / 换回合 / 内容变化时才重绘线索卡（并做入场动画）
      if (first || roundChanged || nextClueKey !== S.clueKey) {
        if (clueOk) {
          applyClue(clue, {
            animate: !first && S.clueKey != null && nextClueKey !== S.clueKey,
            announce: first,
          });
        } else {
          applyClue(null, { animate: false, announce: false });
        }
      }

      if (first) {
        S.lastSec = Math.max(0, Math.ceil(S.remainingMs / 1000));
        S.warned30 = false;
        S.lastRound = S.round;
        root.dataset.phase = S.phase;
      }

      // 已确认但快照已显示自己锁定 / 已结束：清除等待态
      if (S.pendingConfirm && (S.locked[mySlot] || S.phase === 'over')) S.pendingConfirm = false;

      updateTokens(first);
      updateBoardVisuals();
      updateLocks();
      updateControls();

      if (first) {
        setMsg('把两条线索说出口，一起站到那块砖上。', 'info');
        announceSr(clueSentence());
      } else if (roundChanged) {
        setMsg(`第 ${S.round} 回合 · 新线索到手，快和搭档对一下！`, 'info');
      }

      if (S.phase === 'over') {
        S.remainingAt = 0;
      } else if (S.remainingMs <= 30000) {
        maybeWarn30(S.remainingMs);
      }

      root.dataset.phase = S.phase;
      publishDebug();
      const disp = S.phase === 'playing' ? Math.max(0, S.remainingMs - (now - S.remainingAt)) : S.remainingMs;
      refreshTimer(disp);
      if (S.phase === 'playing') maybeWarn30(disp);

      // Season 2 难度简报：仅在 classic 且尚未行动时显示；选择深水后由 deep 快照接管
      const wantBrief = snap.briefing === true && S.phase === 'playing';
      if (wantBrief) {
        S.briefing = true;
        if (!S.briefShown) showBriefing();
        else if (xel.brief) xel.brief.hidden = false;
      } else {
        S.briefing = false;
        if (S.briefShown) hideBriefing();
      }
      root.dataset.mode = S.briefing ? 'briefing' : 'classic';
      root.dataset.briefing = S.briefing ? '1' : '0';
    }

    function onEvent(evt) {
      if (S.destroyed || !evt || typeof evt !== 'object') return;
      const type = typeof evt.type === 'string' ? evt.type : '';
      if (!type) return;
      if (type === 'mode') {
        handleModeEvent(evt);
        return;
      }
      if (S.deep) {
        onDeepEvent(evt);
        return;
      }
      const round = Number.isFinite(evt.round) ? clampInt(evt.round, 1, S.totalRounds) : S.round;

      switch (type) {
        case 'round-start': {
          // 新回合的横幅并进 round-clear 那一条（避免连弹两次盖住新线索），这里只更新提示与读屏。
          if (round <= 1) break;
          if (S.phase === 'playing') setMsg(`第 ${round} 回合 · 新线索到手，快和搭档对一下！`, 'info');
          announceSr(clueSentence());
          sfx('ui-open', { gain: 0.34, rate: 1.08 });
          break;
        }
        case 'lock': {
          const slot = evt.slot === 1 ? 1 : 0;
          const isMine = slot === mySlot;
          sfx(isMine ? 'ui-ready' : 'ui-click', {
            gain: isMine ? 0.34 : 0.62,
            rate: isMine ? 1 : 0.92,
            pan: slot === 0 ? -0.35 : 0.35,
          });
          if (S.phase === 'playing') {
            if (isMine) {
              S.pendingConfirm = false;
              setMsg('你已锁定，等搭档确认…', 'wait');
            } else {
              setMsg('搭档已锁定，就差你了！', 'info');
            }
          }
          updateLocks();
          updateControls();
          break;
        }
        case 'round-clear': {
          const tile = Number.isInteger(evt.tile) ? evt.tile : -1;
          const cleared = Number.isFinite(evt.cleared) ? evt.cleared : S.lit.length;
          const nextRound = Number.isInteger(evt.nextRound) ? evt.nextRound : null;
          resetInputIntent();
          sfx('goal', { gain: 0.58 });
          sfx('perfect', { gain: 0.4, delay: 0.09 });
          if (tile >= 0) burstTile(tile);
          queueFlash({
            title: '对上啦！',
            sub: nextRound
              ? `第 ${nextRound} 回合 · 新线索到手`
              : `第 ${S.totalRounds} 块灯砖亮了 · 灯阵全亮`,
            tone: 'good',
            ms: 1000,
          });
          setMsg(
            nextRound ? `第 ${nextRound} 回合 · 新线索到手，快和搭档对一下！` : '灯阵全亮！',
            'good',
          );
          announceSr(`对上啦，第 ${round} 块灯砖亮了。`);
          updateLocks();
          updateControls();
          break;
        }
        case 'round-fail': {
          const penalty = Number.isFinite(evt.penaltyMs) ? Math.max(0, Math.round(evt.penaltyMs)) : 5000;
          resetInputIntent();
          sfx('fail', { gain: 0.72 });
          sfx('ui-error', { gain: 0.45, delay: 0.04 });
          shakeBoard();
          queueFlash(
            {
              title: `-${Math.round(penalty / 1000)} 秒`,
              sub: '没对上 · 双方解锁，再对一次线索',
              tone: 'bad',
              ms: 1300,
            },
            { priority: true },
          );
          setMsg('差一点！扣 5 秒，再和搭档核对一次线索。', 'bad');
          announceSr('没对上，扣 5 秒，双方解锁。');
          updateLocks();
          updateControls();
          break;
        }
        case 'cleared': {
          resetInputIntent();
          setMsg('灯阵全亮！', 'good');
          break;
        }
        case 'timeout': {
          resetInputIntent();
          setMsg('时间到，灯阵熄灭了…', 'bad');
          break;
        }
        default:
          break;
      }
    }

    function onOver(result) {
      if (S.destroyed) return;
      const res = result && typeof result === 'object' ? result : {};
      const stats = res.stats && typeof res.stats === 'object' ? res.stats : {};
      const failed = stats.coop ? Boolean(stats.failed) : res.reason === 'timeout';
      const deepOver = S.deep;
      S.phase = 'over';
      S.overFailed = failed;
      S.over = {
        reason: typeof res.reason === 'string' ? res.reason : failed ? 'timeout' : 'cleared',
        stats,
      };
      S.remainingAt = 0;
      if (deepOver) {
        S.xPhase = 'over';
        S.xPendingConfirm = false;
        S.xMoveQueue.length = 0;
      }
      if (Number.isFinite(stats.remainingMs)) {
        S.remainingMs = clamp(stats.remainingMs, 0, deepOver ? S.xTotalMs || 240000 : TOTAL_MS);
      }
      if (Number.isFinite(stats.elapsedMs)) S.elapsedMs = Math.max(0, stats.elapsedMs);
      if (Number.isFinite(stats.errors)) S.errors = Math.max(0, Math.round(stats.errors));
      resetInputIntent();
      stopFlash();

      const title =
        typeof stats.title === 'string' && stats.title.trim() ? stats.title.trim() : failed ? '灯阵熄灭' : '灯阵全亮';
      const summary = typeof stats.summary === 'string' ? stats.summary.trim() : '';
      let notes = Array.isArray(stats.notes)
        ? stats.notes.filter((n) => typeof n === 'string' && n.trim()).map((n) => n.trim()).slice(0, 8)
        : [];
      if (!notes.length) {
        // 兼容：即使结算 stats 没有 notes，也用本地已有数据补上关键信息
        const elapsed = Number.isFinite(stats.elapsedMs) ? stats.elapsedMs : S.elapsedMs;
        const remaining = Number.isFinite(stats.remainingMs) ? stats.remainingMs : S.remainingMs;
        const secText = (ms) => {
          const total = Math.max(0, Math.round(ms / 1000));
          return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
        };
        notes = [
          `用时 ${secText(elapsed)}`,
          `剩余 ${secText(remaining)}`,
          `失误 ${Number.isFinite(stats.errors) ? stats.errors : S.errors} 次`,
          `点亮 ${S.lit.length} / ${S.totalRounds}`,
        ];
      }

      root.classList.add('is-over');
      root.classList.toggle('is-cleared', !failed);
      root.classList.toggle('is-failed', failed);
      root.dataset.phase = 'over';

      el.flash.classList.remove('is-on');
      el.end.hidden = false;
      el.end.className = `eg__end eg__end--${failed ? 'failed' : 'cleared'} is-on`;
      el.endKicker.textContent = failed ? 'CO-OP FAILED · 合作失败' : 'CO-OP CLEAR · 合作通关';
      el.endTitle.textContent = title;
      if (summary) {
        el.endSummary.textContent = summary;
        el.endSummary.hidden = false;
      } else {
        el.endSummary.hidden = true;
        el.endSummary.textContent = '';
      }
      el.endNotes.replaceChildren();
      for (const note of notes) {
        const li = document.createElement('li');
        const mark = document.createElement('i');
        mark.setAttribute('aria-hidden', 'true');
        mark.textContent = failed ? '✕' : '✦';
        const span = document.createElement('span');
        span.textContent = note;
        li.append(mark, span);
        el.endNotes.appendChild(li);
      }
      el.endWait.textContent = failed ? '差一点点 · 和搭档复盘一下，再点「再来一局」' : '和搭档击个掌 · 结算马上到';
      el.end.setAttribute('aria-label', `${title}。${summary}。${notes.join('，')}`);

      updateTokens(false);
      updateBoardVisuals();
      updateLocks();
      updateControls();
      refreshTimer(S.remainingMs);
      root.classList.remove('is-low', 'is-critical');
      publishDebug();

      if (failed) {
        sfx('fail', { gain: 0.7 });
        announceSr(`${title}。${summary || ''}。${notes.join('，')}。`);
      } else {
        sfx('combo', { gain: 0.55 });
        sfx('perfect', { gain: 0.4, delay: 0.14 });
        // 全亮的小庆典：已点亮的砖依次再闪一下
        const litTiles = deepOver ? S.xLit.slice() : S.lit.slice();
        litTiles.forEach((tile, i) => {
          later(() => {
            if (deepOver) xBurst(tile);
            else burstTile(tile, { big: true });
          }, 90 + i * 130);
        });
        announceSr(`${title}。${summary || ''}。${notes.join('，')}。`);
      }
      if (deepOver) updateDeepUi();
    }

    /* =====================================================================
     * 10. 主循环
     * ===================================================================== */
    function frame(now) {
      if (S.destroyed) return;
      S.raf = 0;
      if (!S.visible) return;
      const rawDt = (now - S.lastFrame) / 1000;
      const dt = clamp(Number.isFinite(rawDt) ? rawDt : 0.016, 0, 0.1);
      S.lastFrame = now;

      pumpInputs(now);
      if (S.deep) {
        pumpDeepInputs(now);
        refreshDeepTimer(now);
      }
      if (S.briefing && !S.deep) {
        updateBriefingUi();
        const bnow = perfNow();
        if (!S.choiceSent && S.choiceTries < 5 && bnow - S.briefAt >= X_BRIEF_AUTO_MS) {
          chooseMode('standard');
        } else if (S.choiceSent && S.choiceTries < 5 && bnow - S.choiceAt > 1100) {
          S.choiceSent = false;
          if (S.lastChoice) chooseMode(S.lastChoice.mode);
        }
      }
      if (S.hasState && !S.deep) {
        let disp = S.remainingMs;
        if (S.phase === 'playing') disp = Math.max(0, S.remainingMs - (now - S.remainingAt));
        refreshTimer(disp);
        if (S.phase === 'playing') {
          maybeWarn30(disp);
          handleCountTicks(disp);
        }
      }
      if (S.raf == null) S.raf = 0;
      if (!S.destroyed && S.visible) S.raf = requestAnimationFrame(frame);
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

    /* =====================================================================
     * 11. 初始化 / 清理
     * ===================================================================== */
    layout();
    if (typeof ResizeObserver === 'function') {
      try {
        S.resizeObserver = new ResizeObserver(() => {
          if (!S.destroyed) layout();
        });
        S.resizeObserver.observe(root);
      } catch {
        S.resizeObserver = null;
      }
    }
    if (!S.resizeObserver) {
      S.winResizeBound = true;
      window.addEventListener('resize', onWindowResize);
    }
    window.addEventListener('keydown', onKeyDown, false);
    document.addEventListener('visibilitychange', onVisibility);
    S.visible = !(typeof document !== 'undefined' && document.hidden);
    updateControls();
    publishDebug();
    startLoop();

    // 只读调试句柄：只返回当前表现层状态副本，没有任何 setter，也不能推进服务器。
    // E2E 用法：P1 页面读 clue（颜色），P2 页面读 clue（图案），再结合公开 tiles 定位目标砖。
    const debugApi = Object.freeze({
      gameId: 'echo-grid',
      version: 1,
      getState() {
        const liveRemaining = S.deep
          ? S.xHasState && S.xPhase === 'playing' && !(S.xFreezeRemainingMs > 0)
            ? Math.max(0, S.xRemainingMs - (perfNow() - S.xRemainingAt))
            : S.xRemainingMs
          : S.hasState && S.phase === 'playing'
            ? Math.max(0, S.remainingMs - (perfNow() - S.remainingAt))
            : S.remainingMs;
        const overView = S.over
          ? {
              reason: S.over.reason,
              failed: S.overFailed,
              title: S.over.stats?.title || '',
              summary: S.over.stats?.summary || '',
              notes: Array.isArray(S.over.stats?.notes) ? S.over.stats.notes.slice() : [],
            }
          : null;
        if (S.deep) {
          return {
            gameId: 'echo-grid',
            version: 2,
            mode: 'deep',
            mySlot,
            phase: S.xPhase,
            hasState: S.xHasState,
            briefing: false,
            round: S.xRound,
            totalRounds: S.xTotalRounds,
            length: S.xLength,
            remainingMs: Math.round(liveRemaining),
            elapsedMs: S.xElapsedMs,
            errors: S.xErrors,
            tiles: S.xTiles ? S.xTiles.slice() : null,
            grid: X_GRID,
            pos: [
              [S.xPos[0][0], S.xPos[0][1]],
              [S.xPos[1][0], S.xPos[1][1]],
            ],
            locked: [S.xLocked[0], S.xLocked[1]],
            lit: S.xLit.slice(),
            clue: S.xClue ? { ...S.xClue } : null,
            echoHint: S.xEchoHint ? { value: S.xEchoHint.value, label: S.xEchoHint.label } : null,
            special: { wild: S.xSpecial.wild, warps: S.xSpecial.warps.slice(), seals: S.xSpecial.seals.slice() },
            energy: S.xEnergy,
            energyMax: S.xEnergyMax,
            freezeRemainingMs: S.xFreezeRemainingMs,
            roles: S.xRoles.slice(),
            roleSwapped: S.xRoleSwapped,
            swapRound: S.xSwapRound,
            over: overView,
          };
        }
        return {
          gameId: 'echo-grid',
          version: 2,
          mode: S.briefing ? 'briefing' : 'classic',
          briefing: S.briefing,
          mySlot,
          phase: S.phase,
          hasState: S.hasState,
          round: S.round,
          totalRounds: S.totalRounds,
          remainingMs: Math.round(liveRemaining),
          elapsedMs: S.elapsedMs,
          errors: S.errors,
          tiles: S.tiles ? S.tiles.slice() : null,
          pos: [
            [S.pos[0][0], S.pos[0][1]],
            [S.pos[1][0], S.pos[1][1]],
          ],
          locked: [S.locked[0], S.locked[1]],
          lit: S.lit.slice(),
          clue: S.clueValue >= 0 ? { kind: S.clueKind, value: S.clueValue, label: S.clueLabel } : null,
          over: overView,
        };
      },
    });
    try {
      window.__echoGrid = debugApi;
    } catch {
      /* ignore */
    }
    // 让键盘焦点回到本游戏，避免开局时 Enter 误触大厅里残留焦点的按钮。
    try {
      root.focus({ preventScroll: true });
    } catch {
      /* ignore */
    }

    function destroy() {
      if (S.destroyed) return;
      S.destroyed = true;
      stopLoop();
      if (S.layoutRaf) cancelAnimationFrame(S.layoutRaf);
      S.layoutRaf = 0;
      for (const id of S.timers) clearTimeout(id);
      S.timers.clear();
      if (S.flashTimer) clearTimeout(S.flashTimer);
      S.flashTimer = null;
      try {
        S.resizeObserver?.disconnect();
      } catch {
        /* ignore */
      }
      if (S.winResizeBound) window.removeEventListener('resize', onWindowResize);
      window.removeEventListener('keydown', onKeyDown, false);
      document.removeEventListener('visibilitychange', onVisibility);
      try {
        root.removeEventListener('contextmenu', onContextMenu);
      } catch {
        /* ignore */
      }
      try {
        if (root.parentNode) root.parentNode.removeChild(root);
      } catch {
        /* ignore */
      }
      try {
        if (window.__echoGrid === debugApi) delete window.__echoGrid;
      } catch {
        /* ignore */
      }
      S.el = null;
      S.tileEls = [];
      S.pipEls = [];
      S.tokEls = [];
    }

    return { onState, onEvent, onOver, destroy };
  },
};
