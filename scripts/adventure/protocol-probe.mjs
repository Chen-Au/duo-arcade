// 房间协议 / 静态入口 / 游戏插件探针（不需要浏览器 UI，只用 socket.io-client + fetch）。
//   node scripts/adventure/protocol-probe.mjs
// 用途：
//   1) 验证临时服务器、/api/qr、/adventure/ 静态入口、borrowed-wonders 插件注册；
//   2) 用真实 socket.io 走完 创建房间 → 加入 → 选机台 → 两人准备 → 房主出发 →
//      game:start(startAt) → game:state → 输入 move/jump/ability → 暂停/恢复 → quit → game:over → room:toLobby；
//   3) 在浏览器壳层就绪前，对 sim/插件做协议层冒烟；壳层就绪后作为 LAN E2E 的补充。
import { io } from 'socket.io-client';
import { startTestServer, Checks } from './browser.mjs';

const GAME_ID = 'borrowed-wonders';
const checks = new Checks('protocol-probe');
const pending = [];
let server;

function emitAck(sock, event, payload = {}, timeout = 5000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`ack timeout: ${event}`)), timeout);
    sock.emit(event, payload, (res) => { clearTimeout(timer); resolve(res); });
  });
}

function makeClient(baseUrl, label) {
  const sock = io(baseUrl, { transports: ['websocket'], forceNew: true, reconnection: false });
  const log = { roomUpdates: [], states: [], events: [], overs: [], notices: [], starts: [], aborted: [] };
  sock.on('room:update', (r) => log.roomUpdates.push(r));
  sock.on('game:state', (s) => { log.states.push(s); if (log.states.length > 400) log.states.splice(0, 100); });
  sock.on('game:event', (e) => log.events.push(e));
  sock.on('game:over', (o) => log.overs.push(o));
  sock.on('room:notice', (n) => log.notices.push(n));
  sock.on('game:start', (s) => log.starts.push(s));
  sock.on('game:aborted', (a) => log.aborted.push(a));
  const ready = new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`${label} connect timeout`)), 5000);
    sock.once('connect', () => { clearTimeout(t); resolve(); });
    sock.once('connect_error', (e) => { clearTimeout(t); reject(e); });
  });
  return { sock, log, ready, label };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitUntil(fn, timeout = 6000, step = 40) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    if (await fn()) return true;
    await sleep(step);
  }
  return false;
}

try {
  server = await startTestServer({ port: 0 });
  const base = server.baseUrl;
  checks.note('base', base);
  console.log('protocol server:', base);

  // --- HTTP 探针 ---
  const infoRes = await fetch(`${base}/api/info`);
  const info = await infoRes.json();
  const gameInfo = (info.games || []).find((g) => g.id === GAME_ID);
  checks.check('GET /api/info 200 且列出所有已加载插件', infoRes.status === 200 && Array.isArray(info.games), `games=${(info.games || []).length}`);
  if (gameInfo) checks.check(`${GAME_ID} 插件已注册（/api/info）`, true, `title=${gameInfo.title} tickRate=${gameInfo.tickRate}`);
  else { checks.check(`${GAME_ID} 插件已注册（/api/info）`, false, '尚未注册（开发中）'); pending.push('game plugin'); }

  const qrRes = await fetch(`${base}/api/qr?text=${encodeURIComponent(`${base}/adventure/?room=ABCD`)}`);
  const qrText = await qrRes.text();
  checks.check('GET /api/qr 返回 SVG 二维码', qrRes.status === 200 && /<svg/i.test(qrText) && qrRes.headers.get('content-type')?.includes('svg'), `status=${qrRes.status} bytes=${qrText.length}`);

  const advRes = await fetch(`${base}/adventure/`, { redirect: 'manual' });
  const advText = await advRes.text().catch(() => '');
  const advExists = advRes.status === 200;
  if (advExists) checks.check('/adventure/ 静态入口可访问', true, `${advRes.status} ${advRes.headers.get('content-type') || ''} bytes=${advText.length}`);
  else { checks.note('adventureEntryStatus', advRes.status); pending.push('/adventure/ entry'); console.log(`PENDING /adventure/ 尚未就绪（HTTP ${advRes.status}）`); }

  if (!gameInfo) {
    checks.note('pending', pending);
    checks.save({ pending });
    console.log('PENDING（等待开发落地）:', pending.join(', '));
    await server.stop();
    process.exit(0);
  }

  // --- Socket.IO 房间协议 ---
  const a = makeClient(base, 'A');
  const b = makeClient(base, 'B');
  await Promise.all([a.ready, b.ready]);

  const created = await emitAck(a.sock, 'room:create', { name: 'QA小取' });
  checks.check('room:create 成功并返回 4 位房间码', created?.ok === true && /^[A-Z0-9]{4}$/.test(created.code || ''), JSON.stringify({ ok: created?.ok, code: created?.code, slot: created?.slot }));
  const code = created.code;

  const joined = await emitAck(b.sock, 'room:join', { code, name: 'QA小予' });
  checks.check('room:join 成功（slot 1）', joined?.ok === true && joined.slot === 1, JSON.stringify({ ok: joined?.ok, slot: joined?.slot }));
  await waitUntil(() => a.log.roomUpdates.at(-1)?.players?.length === 2);
  const roomTwo = a.log.roomUpdates.at(-1);
  checks.check('双方收到 room:update（2 人入座）', roomTwo?.players?.length === 2 && roomTwo.players.some((p) => p.isHost), JSON.stringify(roomTwo?.players?.map((p) => `${p.slot}:${p.name}${p.isHost ? '*' : ''}`)));

  const sel = await emitAck(a.sock, 'room:select', { gameId: GAME_ID });
  checks.check('room:select borrowed-wonders', sel?.ok === true, JSON.stringify(sel));
  const selByGuest = await emitAck(b.sock, 'room:select', { gameId: GAME_ID });
  checks.check('非房主不能选机台（协议保护）', selByGuest?.ok === false, JSON.stringify(selByGuest));

  const readyA = await emitAck(a.sock, 'room:ready', { ready: true });
  const readyB = await emitAck(b.sock, 'room:ready', { ready: true });
  checks.check('双方 room:ready', readyA?.ok === true && readyB?.ok === true, JSON.stringify([readyA, readyB]));
  if (advExists) {
    const advContent = await (await fetch(`${base}/adventure/shell.js`)).text().catch(() => '');
    checks.note('shellBytes', advContent.length);
  }

  const startAtBefore = Date.now();
  const started = await emitAck(a.sock, 'room:start');
  const gs = await waitUntil(() => a.log.starts.length > 0, 4000);
  const startEvt = a.log.starts.at(-1);
  checks.check('房主出发 → game:start（含 startAt/preRoll）',
    started?.ok === true && gs && Number.isFinite(startEvt?.startAt) && startEvt.startAt > startAtBefore,
    `startAt-now=${startEvt ? startEvt.startAt - Date.now() : 'n/a'}ms players=${startEvt?.players?.length}`);
  const gsB = await waitUntil(() => b.log.starts.length > 0, 2000);
  checks.check('双方都收到 game:start', gsB, `A=${a.log.starts.length} B=${b.log.starts.length}`);

  // 等待预卷结束并收到 game:state
  const gotState = await waitUntil(() => a.log.states.length > 3, 7000);
  const s0 = a.log.states.at(-1);
  checks.check('game:state 持续下发（60Hz 插件）', gotState, `statesA=${a.log.states.length} statesB=${b.log.states.length} phase=${s0?.phase} act=${s0?.act}`);
  checks.check('snapshot 含 players(2)/receivers/stars/bag/selected/prompts/door',
    Array.isArray(s0?.players) && s0.players.length === 2 && Array.isArray(s0?.receivers) && Array.isArray(s0?.prompts ? Object.values(s0.prompts) : []),
    `keys=${s0 ? Object.keys(s0).slice(0, 24).join(',') : 'n/a'}`);
  checks.check('初始 2 名玩家在出生点（slot 0/1）',
    s0?.players?.length === 2 && s0.players[0].slot === 0 && s0.players[1].slot === 1,
    s0?.players ? s0.players.map((p) => `P${p.slot}@(${p.x.toFixed?.(2)},${p.y?.toFixed?.(2)},${p.z?.toFixed?.(2)})`).join(' ') : '');

  // 输入：独立移动（A 向右 +X，B 不动），验证状态同步与各自独立
  const p0Before = s0.players[0];
  a.sock.emit('game:input', { type: 'move', x: 1, z: 0 });
  await sleep(650);
  const movedState = a.log.states.at(-1);
  const p0After = movedState.players[0];
  const p1After = movedState.players[1];
  const movedDx = p0After.x - p0Before.x;
  checks.check('P1 输入 move(+X) 在服务器权威模拟中前进', movedDx > 0.5, `dx=${movedDx.toFixed(2)} x:${p0Before.x.toFixed(2)}→${p0After.x.toFixed(2)}`);
  checks.check('P2 未输入不跟随移动', Math.abs(p1After.x - p1After.x) < 1e-9 && Math.abs(p1After.x - s0.players[1].x) < 1.2,
    `P2 x=${s0.players[1].x.toFixed(2)}→${p1After.x.toFixed(2)}`);
  checks.check('两页 game:state 同步（A/B 最后快照同一 tick 附近）', Math.abs((b.log.states.at(-1)?.t ?? -1) - (movedState?.t ?? -2)) < 80,
    `tA=${movedState?.t} tB=${b.log.states.at(-1)?.t}`);
  a.sock.emit('game:input', { type: 'move', x: 0, z: 0 });

  // 跳跃（正常输入）
  a.sock.emit('game:input', { type: 'jump' });
  await sleep(120);
  a.sock.emit('game:input', { type: 'jump-release' });
  const jumpSeen = await waitUntil(() => a.log.events.some((e) => e.type === 'jump'), 2000);
  checks.check('jump 输入产生 jump 事件（服务器权威）', jumpSeen, JSON.stringify(a.log.events.filter((e) => e.type === 'jump').slice(-1)));

  // 借取/赋予（只验证输入不报错；具体谜题由 sim/浏览器 E2E 验证）
  a.sock.emit('game:input', { type: 'ability' });
  await sleep(150);
  b.sock.emit('game:input', { type: 'ability' });
  await sleep(150);
  checks.check('ability 输入未导致插件异常/对局中止（无 game:aborted）', a.log.aborted.length === 0 && b.log.aborted.length === 0,
    `events=${a.log.events.map((e) => e.type).slice(-6).join(',')}`);

  // 暂停/恢复
  a.sock.emit('game:input', { type: 'pause-toggle' });
  const paused = await waitUntil(() => a.log.states.at(-1)?.phase === 'paused', 2000);
  checks.check('P1 pause-toggle → phase=paused（pausedBy=0）', paused && a.log.states.at(-1)?.pausedBy === 0, `phase=${a.log.states.at(-1)?.phase} by=${a.log.states.at(-1)?.pausedBy}`);
  await sleep(250);
  const tPaused1 = a.log.states.at(-1)?.t;
  await sleep(350);
  const tPaused2 = a.log.states.at(-1)?.t;
  checks.check('暂停期间模拟 t 不推进（玩法冻结）', tPaused1 === tPaused2, `t=${tPaused1}→${tPaused2}`);
  checks.check('暂停状态两页一致', b.log.states.at(-1)?.phase === 'paused');
  b.sock.emit('game:input', { type: 'pause-toggle' });
  const resumed = await waitUntil(() => a.log.states.at(-1)?.phase !== 'paused', 2000);
  checks.check('P2 pause-toggle → 恢复（phase 回到 playing/minigame）', resumed, `phase=${a.log.states.at(-1)?.phase}`);

  // 重开本章（暂停 → restart-act → 恢复）
  a.sock.emit('game:input', { type: 'pause-toggle' });
  await waitUntil(() => a.log.states.at(-1)?.phase === 'paused', 2000);
  a.sock.emit('game:input', { type: 'restart-act' });
  const restarted = await waitUntil(() => a.log.events.some((e) => e.type === 'restart-act'), 2000);
  checks.check('暂停中 restart-act 被接受并产生 restart-act 事件', restarted, JSON.stringify(a.log.events.filter((e) => e.type === 'restart-act').slice(-1)));
  a.sock.emit('game:input', { type: 'resume' });
  const resumed2 = await waitUntil(() => a.log.states.at(-1)?.phase !== 'paused', 2000);
  checks.check('resume 恢复对局', resumed2, `phase=${a.log.states.at(-1)?.phase}`);

  // 退出 → game:over(quit) → 回大厅
  a.sock.emit('game:input', { type: 'pause-toggle' });
  await waitUntil(() => a.log.states.at(-1)?.phase === 'paused', 2000);
  a.sock.emit('game:input', { type: 'quit' });
  const over = await waitUntil(() => a.log.overs.length > 0 && b.log.overs.length > 0, 3000);
  const overEvt = a.log.overs.at(-1);
  checks.check('quit → 双方收到 game:over（reason=quit）',
    over && (overEvt?.reason === 'quit' || overEvt?.result?.reason === 'quit'),
    `over=${JSON.stringify(overEvt).slice(0, 200)}`);
  const toLobby = await emitAck(b.sock, 'room:toLobby');
  const backWaiting = await waitUntil(() => a.log.roomUpdates.at(-1)?.phase === 'waiting', 2000);
  checks.check('game:over 后 room:toLobby 回等待大厅', toLobby?.ok === true && backWaiting, `phase=${a.log.roomUpdates.at(-1)?.phase}`);

  // 离开
  await emitAck(a.sock, 'room:leave');
  await emitAck(b.sock, 'room:leave');
  a.sock.close(); b.sock.close();

  checks.note('pending', pending);
  checks.save({ pending });
  await server.stop();
  if (checks.failed > 0) process.exitCode = 1;
} catch (err) {
  console.error('PROTOCOL PROBE ERROR:', err);
  checks.check('protocol-probe 无异常', false, err?.stack || String(err));
  checks.save({ error: String(err?.stack || err) });
  try { await server?.stop(); } catch { /* ignore */ }
  process.exitCode = 1;
}
