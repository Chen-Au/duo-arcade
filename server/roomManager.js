// 权威房间管理器：2 人房间、选游戏、准备、预卷、游戏循环、重连、结算、再来一局。
import crypto from 'node:crypto';

export const PRE_ROLL_MS = 3200;
export const GRACE_MS = 10000;
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const MIN_TICK_RATE = 10;
const MAX_TICK_RATE = 60;

function safeString(value, max = 64) {
  return typeof value === 'string' ? value.slice(0, max) : '';
}

export function sanitizeName(raw, slot = 0) {
  let name = safeString(raw, 24).replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim();
  if (!name) name = slot === 0 ? '玩家一号' : '玩家二号';
  if (name.length > 12) name = Array.from(name).slice(0, 12).join('');
  return name;
}

function sanitizeProfileId(raw) {
  return safeString(raw, 80).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64);
}

/**
 * 长线存档归属：优先用两台设备各自持久化的 profileId（排序后哈希），
 * 这样昵称变了、换个房间仍然能续上同一份本地存档；老客户端没带 profileId 时退回昵称。
 */
export function deriveSavePairKey(players = []) {
  const list = Array.isArray(players) ? players.filter(Boolean) : [];
  const ids = list.map((p) => sanitizeProfileId(p.profileId)).filter(Boolean);
  let basis = '';
  if (ids.length === 2) basis = `id:${ids.slice().sort().join('|')}`;
  else basis = `name:${list.map((p) => safeString(p.name, 24)).sort().join('|')}`;
  return crypto.createHash('sha256').update(`duo-save:${basis}`).digest('hex').slice(0, 24);
}

function cleanCode(raw) {
  return safeString(raw, 8).trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function makeToken() {
  return crypto.randomBytes(18).toString('base64url');
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return function rand() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function createRoomManager(io, games, options = {}) {
  const preRollMs = Math.max(0, Number(options.preRollMs ?? PRE_ROLL_MS));
  const graceMs = Math.max(50, Number(options.graceMs ?? GRACE_MS));
  const clock = typeof options.now === 'function' ? options.now : () => Date.now();
  const logger = options.logger || console;
  const rooms = new Map();

  const rngSeed = Number.isFinite(options.seed) ? options.seed : Date.now() % 2147483647;

  function uniqueCode() {
    for (let i = 0; i < 100; i += 1) {
      let code = '';
      for (let j = 0; j < 4; j += 1) {
        code += CODE_ALPHABET[crypto.randomInt(0, CODE_ALPHABET.length)];
      }
      if (!rooms.has(code)) return code;
    }
    return crypto.randomBytes(3).toString('hex').toUpperCase().slice(0, 4);
  }

  function playersOf(room) {
    return room.players.filter(Boolean);
  }

  /** 存档里要记下的「这对玩家」：昵称 + 持久玩家 ID（profileId），不含 token / socketId。 */
  function saveIdentityOf(players) {
    return players.map((p) => ({ slot: p.slot, name: p.name, id: p.profileId || '' }));
  }

  /**
   * 长线游戏的 snapshot 里带 save 字段时，统一注入双方昵称与 ID。
   * 这样任何长线机台（包括后续新增的）都会自动把主人的身份带给存档菜单，不需要各游戏自己拼。
   */
  function withSaveIdentity(raw, players) {
    const snapshot = raw && typeof raw === 'object' ? { ...raw } : {};
    const save = snapshot.save;
    if (save && typeof save === 'object' && !Array.isArray(save)) {
      const oldIdentity = save.identity && typeof save.identity === 'object' && !Array.isArray(save.identity) ? save.identity : {};
      snapshot.save = { ...save, identity: { ...oldIdentity, players: saveIdentityOf(players) } };
    }
    return snapshot;
  }

  function publicRoom(room) {
    return {
      code: room.code,
      phase: room.phase,
      gameId: room.gameId,
      gameTitle: room.gameDef?.title || null,
      hostSlot: room.hostSlot,
      preRollMs,
      startAt: room.phase === 'playing' ? room.startAt : null,
      players: playersOf(room).map((p) => ({
        slot: p.slot,
        name: p.name,
        connected: p.connected,
        ready: p.ready,
        rematch: p.rematch,
        isHost: p.slot === room.hostSlot,
      })),
      lastResult: room.phase === 'over' ? room.lastResult : null,
    };
  }

  function emitRoom(room) {
    io.to(room.code).emit('room:update', publicRoom(room));
  }

  function notify(room, type, extra = {}) {
    io.to(room.code).emit('room:notice', { type, ...extra });
  }

  function resetReady(room) {
    for (const p of playersOf(room)) {
      p.ready = false;
      p.rematch = false;
    }
  }

  function clearGameTimers(room) {
    if (room.startTimer) clearTimeout(room.startTimer);
    if (room.loopTimer) clearTimeout(room.loopTimer);
    room.startTimer = null;
    room.loopTimer = null;
    room.gameStarted = false;
  }

  function resetGame(room) {
    clearGameTimers(room);
    room.game = null;
    room.gameDef = null;
    room.startAt = 0;
    room.lastResult = null;
    room.rematch = false;
  }

  function finishGame(room, result) {
    clearGameTimers(room);
    const safeResult = result && typeof result === 'object' ? result : {};
    let winner = safeResult.winner;
    if (winner !== 0 && winner !== 1 && winner !== null) winner = null;
    const payload = {
      gameId: room.gameId,
      winner,
      reason: safeString(safeResult.reason, 64) || 'finished',
      stats: safeResult.stats && typeof safeResult.stats === 'object' ? safeResult.stats : {},
      players: playersOf(room).map((p) => ({ slot: p.slot, name: p.name })),
      serverNow: clock(),
    };
    room.phase = 'over';
    room.lastResult = payload;
    resetReady(room);
    io.to(room.code).emit('game:over', payload);
    emitRoom(room);
  }

  function tickRoom(room) {
    if (room.phase !== 'playing' || !room.game) return;
    const game = room.game;
    try {
      const dt = 1000 / room.tickRate;
      game.tick(dt);
      const players = playersOf(room);
      let commonSnapshot = null;
      const needsPrivate =
        typeof game.snapshotFor === 'function' && players.some((p) => p.connected && p.socketId);
      if (needsPrivate) {
        for (const p of players) {
          if (!p.connected || !p.socketId) continue;
          let raw = null;
          try {
            raw = game.snapshotFor(p.slot);
          } catch (err) {
            logger.error?.(`[room ${room.code}] 游戏 ${room.gameId} snapshotFor(${p.slot}) 出错: ${err?.message || err}`);
          }
          if (raw == null) {
            if (commonSnapshot == null) {
              const common = typeof game.snapshot === 'function' ? game.snapshot() : {};
              commonSnapshot = common && typeof common === 'object' ? common : {};
            }
            raw = commonSnapshot;
          }
          const snapshot = withSaveIdentity(raw, players);
          snapshot.serverNow = clock();
          io.to(p.socketId).emit('game:state', snapshot);
        }
      } else {
        const snapshotRaw = typeof game.snapshot === 'function' ? game.snapshot() : {};
        const snapshot = withSaveIdentity(snapshotRaw, players);
        snapshot.serverNow = clock();
        io.to(room.code).emit('game:state', snapshot);
      }
      const events = typeof game.events === 'function' ? game.events() : [];
      if (Array.isArray(events)) {
        for (const ev of events) {
          if (ev && typeof ev === 'object' && typeof ev.type === 'string') {
            io.to(room.code).emit('game:event', { ...ev, serverNow: clock() });
          }
        }
      }
      const result = typeof game.result === 'function' ? game.result() : null;
      if (result) finishGame(room, result);
    } catch (err) {
      logger.error?.(`[room ${room.code}] 游戏 ${room.gameId} tick 出错: ${err?.stack || err}`);
      abortGame(room, 'game-error');
    }
  }

  function startGame(room, gameId) {
    const def = games.get(gameId);
    if (!def) return { ok: false, error: '这台机台暂时没准备好' };
    const players = playersOf(room);
    if (players.length !== 2 || players.some((p) => !p.connected)) {
      return { ok: false, error: '需要两位玩家都在线才能开战' };
    }
    clearGameTimers(room);
    resetReady(room);
    room.lastResult = null;
    const startAt = clock() + preRollMs;
    const pairKey = deriveSavePairKey(players);
    const identity = saveIdentityOf(players);
    let store;
    try {
      if (options.saveStore && typeof options.saveStore.scope === 'function') {
        store = options.saveStore.scope(gameId, pairKey, { players: identity });
      }
    } catch (err) {
      logger.error?.(`[room ${room.code}] 打开本地存档失败: ${err?.message || err}`);
    }
    let instance;
    try {
      instance = def.create({
        players: players.map((p) => ({ slot: p.slot, name: p.name })),
        startAt,
        now: clock,
        rng: mulberry32((rngSeed + Date.now()) >>> 0),
        store,
        saveKey: pairKey,
      });
      if (!instance || typeof instance.tick !== 'function') {
        throw new Error('插件 create() 返回的实例缺少 tick()');
      }
    } catch (err) {
      logger.error?.(`[room ${room.code}] 创建游戏 ${gameId} 失败: ${err?.stack || err}`);
      room.phase = 'waiting';
      resetGame(room);
      return { ok: false, error: '机台启动失败，请换一台试试' };
    }

    const tickRate = Math.max(MIN_TICK_RATE, Math.min(MAX_TICK_RATE, Number(def.tickRate) || 30));
    room.phase = 'playing';
    room.gameId = gameId;
    room.gameDef = def;
    room.game = instance;
    room.startAt = startAt;
    room.tickRate = tickRate;
    room.gameStarted = false;

    emitRoom(room);
    io.to(room.code).emit('game:start', {
      gameId,
      startAt,
      serverNow: clock(),
      players: players.map((p) => ({ slot: p.slot, name: p.name })),
    });

    const delay = Math.max(0, startAt - clock());
    room.startTimer = setTimeout(() => {
      room.startTimer = null;
      if (room.phase !== 'playing' || room.game !== instance) return;
      room.gameStarted = true;
      const dt = 1000 / tickRate;
      // 以真实经过时间累积固定步长：Windows 的定时器粒度常为 ~15-31ms，
      // 若每次只 tick 固定 dt，游戏时间会比墙钟慢一半以上。这里用 accumulator
      // 在每次回调里补齐应走的 tick；物理仍保持固定步长，插件无需改动。
      let last = performance.now() - dt;
      let acc = 0;
      const loopOnce = () => {
        if (room.phase !== 'playing' || room.game !== instance) return;
        const now = performance.now();
        let elapsed = now - last;
        last = now;
        // 电脑休眠/标签页被挂起后回来，不一口气补上几分钟的帧
        if (elapsed > 500) elapsed = 500;
        acc += elapsed;
        let steps = 0;
        while (acc + 0.01 >= dt && steps < 8) {
          tickRoom(room);
          acc -= dt;
          steps += 1;
          if (room.phase !== 'playing' || room.game !== instance) {
            acc = 0;
            break;
          }
        }
        // 真落后太多就丢掉积压，保证接下来能追上真实时间
        if (acc > dt) acc = dt;
        if (room.phase === 'playing' && room.game === instance) {
          const wait = Math.max(1, dt - acc);
          room.loopTimer = setTimeout(loopOnce, wait);
        }
      };
      loopOnce();
    }, delay);

    return { ok: true };
  }

  function abortGame(room, reason = 'aborted') {
    if (room.phase !== 'playing' && !room.game) return;
    const gameId = room.gameId;
    clearGameTimers(room);
    room.phase = 'waiting';
    resetGame(room);
    resetReady(room);
    io.to(room.code).emit('game:aborted', { gameId, reason });
    emitRoom(room);
  }

  function promoteHost(room) {
    if (room.hostSlot != null) {
      const current = room.players[room.hostSlot];
      if (current && current.connected) return;
      if (current) return; // 仍保留座位，等重连
    }
    const candidate = playersOf(room).find((p) => p.connected) || playersOf(room)[0];
    room.hostSlot = candidate ? candidate.slot : null;
  }

  function removePlayer(room, slot, { reason = 'left', silent = false } = {}) {
    const player = room.players[slot];
    if (!player) return;
    if (player.graceTimer) clearTimeout(player.graceTimer);
    const name = player.name;
    const wasPlaying = room.phase === 'playing';
    const gameId = room.gameId;
    room.players[slot] = null;
    if (wasPlaying) {
      clearGameTimers(room);
      room.phase = 'waiting';
      resetGame(room);
      io.to(room.code).emit('game:aborted', { gameId, reason: 'player-left' });
    }
    if (room.phase === 'over') {
      room.phase = 'waiting';
      room.lastResult = null;
    }
    resetReady(room);
    const remaining = playersOf(room);
    if (!remaining.length) {
      rooms.delete(room.code);
      return;
    }
    if (room.hostSlot === slot) {
      const candidate = remaining.find((p) => p.connected) || remaining[0];
      room.hostSlot = candidate ? candidate.slot : null;
    }
    if (!silent) {
      io.to(room.code).emit('room:notice', {
        type: reason === 'timeout' ? 'opponent-timeout' : 'opponent-left',
        name,
      });
      emitRoom(room);
    }
  }

  function scheduleGrace(room, player) {
    if (player.graceTimer) clearTimeout(player.graceTimer);
    player.graceTimer = setTimeout(() => {
      player.graceTimer = null;
      const stillThere = room.players[player.slot];
      if (!stillThere || stillThere.connected) return;
      removePlayer(room, player.slot, { reason: 'timeout' });
    }, graceMs);
    if (typeof player.graceTimer.unref === 'function') player.graceTimer.unref();
  }

  function leaveCurrent(socket, { silent = false, reason = 'left' } = {}) {
    const code = socket.data?.roomCode;
    if (!code) return;
    const room = rooms.get(code);
    const slot = socket.data?.slot;
    socket.leave(code);
    socket.data.roomCode = null;
    socket.data.slot = null;
    socket.data.token = null;
    if (!room) return;
    removePlayer(room, slot, { silent, reason });
  }

  function findSeat(socket) {
    const code = socket.data?.roomCode;
    if (!code) return null;
    const room = rooms.get(code);
    if (!room) return null;
    const slot = socket.data.slot;
    const player = room.players[slot];
    if (!player || player.socketId !== socket.id) return null;
    return { room, player, slot };
  }

  function getName(room, slot) {
    return room.players[slot]?.name || `玩家${slot + 1}`;
  }

  io.on('connection', (socket) => {
    socket.data.roomCode = null;
    socket.data.slot = null;
    socket.data.token = null;

    const ack = (cb, payload) => {
      if (typeof cb === 'function') cb(payload);
    };
    const fail = (cb, error) => ack(cb, { ok: false, error });

    socket.on('clock:sync', (payload, cb) => {
      const t0 = Number(payload?.t0) || 0;
      ack(cb, { t0, t1: clock() });
    });

    socket.on('room:create', (payload, cb) => {
      if (socket.data.roomCode) {
        return fail(cb, '你已经在房间里了');
      }
      const slot = 0;
      const code = uniqueCode();
      const token = makeToken();
      const player = {
        slot,
        name: sanitizeName(payload?.name, slot),
        profileId: sanitizeProfileId(payload?.profileId),
        token,
        socketId: socket.id,
        connected: true,
        ready: false,
        rematch: false,
        graceTimer: null,
      };
      const room = {
        code,
        hostSlot: 0,
        phase: 'waiting',
        gameId: null,
        gameDef: null,
        game: null,
        startAt: 0,
        tickRate: 30,
        gameStarted: false,
        startTimer: null,
        loopTimer: null,
        lastResult: null,
        players: [player, null],
        createdAt: clock(),
      };
      rooms.set(code, room);
      socket.join(code);
      socket.data.roomCode = code;
      socket.data.slot = slot;
      socket.data.token = token;
      emitRoom(room);
      ack(cb, { ok: true, code, token, slot, room: publicRoom(room) });
    });

    socket.on('room:join', (payload, cb) => {
      if (socket.data.roomCode) return fail(cb, '你已经在房间里了');
      const code = cleanCode(payload?.code);
      const room = rooms.get(code);
      if (!room) return fail(cb, '没有找到这个房间，再核对一下暗号？');
      if (room.phase !== 'waiting') return fail(cb, '这局已经开始了，等下一局吧');
      if (playersOf(room).length >= 2) return fail(cb, '房间已满，等对手回来或换一个房间');
      const slot = room.players[0] ? 1 : 0;
      if (room.players[slot]) return fail(cb, '房间已满');
      const token = makeToken();
      const player = {
        slot,
        name: sanitizeName(payload?.name, slot),
        profileId: sanitizeProfileId(payload?.profileId),
        token,
        socketId: socket.id,
        connected: true,
        ready: false,
        rematch: false,
        graceTimer: null,
      };
      room.players[slot] = player;
      if (room.hostSlot == null) room.hostSlot = slot;
      resetReady(room);
      socket.join(code);
      socket.data.roomCode = code;
      socket.data.slot = slot;
      socket.data.token = token;
      emitRoom(room);
      socket.to(code).emit('room:notice', { type: 'player-joined', name: player.name, slot });
      ack(cb, { ok: true, code, token, slot, room: publicRoom(room) });
    });

    socket.on('room:resume', (payload, cb) => {
      const code = cleanCode(payload?.code);
      const token = safeString(payload?.token, 100);
      const room = rooms.get(code);
      if (!room) return fail(cb, '房间已经打烊了');
      const player = playersOf(room).find((p) => p.token === token);
      if (!player) return fail(cb, '这个座位已经失效了');
      if (socket.data.roomCode && socket.data.roomCode !== code) leaveCurrent(socket, { silent: true });
      if (player.graceTimer) {
        clearTimeout(player.graceTimer);
        player.graceTimer = null;
      }
      // 同一 token 的旧连接让位
      if (player.socketId && player.socketId !== socket.id) {
        const old = io.sockets.sockets.get(player.socketId);
        if (old) {
          old.leave(code);
          old.data.roomCode = null;
          old.data.slot = null;
          old.data.token = null;
          old.emit('session:replaced');
        }
      }
      player.socketId = socket.id;
      player.connected = true;
      socket.join(code);
      socket.data.roomCode = code;
      socket.data.slot = player.slot;
      socket.data.token = token;
      if (room.phase === 'playing') {
        // 客户端重新连上时无法补发整局游戏事件；取消本局，双方回大厅重开，最稳。
        abortGame(room, 'reconnected');
      }
      if (room.phase === 'over') {
        room.phase = 'waiting';
        resetGame(room);
        resetReady(room);
      }
      emitRoom(room);
      ack(cb, { ok: true, code, token, slot: player.slot, room: publicRoom(room) });
    });

    socket.on('room:select', (payload, cb) => {
      const seat = findSeat(socket);
      if (!seat) return fail(cb, '你不在房间里');
      const { room, slot } = seat;
      if (room.phase !== 'waiting') return fail(cb, '游戏进行中，不能换机台');
      if (slot !== room.hostSlot) return fail(cb, '只有房主可以选机台');
      const gameId = safeString(payload?.gameId, 40);
      const def = games.get(gameId);
      if (!def) return fail(cb, '这台机台暂时没准备好');
      if (room.gameId !== gameId) {
        room.gameId = gameId;
        resetReady(room);
      }
      emitRoom(room);
      ack(cb, { ok: true });
    });

    socket.on('room:ready', (payload, cb) => {
      const seat = findSeat(socket);
      if (!seat) return fail(cb, '你不在房间里');
      const { room, player } = seat;
      if (room.phase !== 'waiting') return fail(cb, '现在不能准备');
      const players = playersOf(room);
      if (players.length !== 2) return fail(cb, '等另一位玩家进来再准备');
      if (players.some((p) => !p.connected)) return fail(cb, '对手掉线了，等 TA 回来再准备');
      const want = Boolean(payload?.ready);
      if (want && !room.gameId) return fail(cb, '先让房主选一台机台');
      player.ready = want;
      player.rematch = false;
      emitRoom(room);
      ack(cb, { ok: true });
    });

    socket.on('room:start', (payload, cb) => {
      const seat = findSeat(socket);
      if (!seat) return fail(cb, '你不在房间里');
      const { room, slot } = seat;
      if (room.phase !== 'waiting') return fail(cb, '现在不能开战');
      if (slot !== room.hostSlot) return fail(cb, '只有房主可以开战');
      if (!room.gameId) return fail(cb, '先选一台机台');
      const players = playersOf(room);
      if (players.length !== 2) return fail(cb, '还差一位玩家');
      if (players.some((p) => !p.connected)) return fail(cb, '对手掉线了，等 TA 回来再开战');
      if (!players.every((p) => p.ready)) return fail(cb, '两个人都准备好才能开战');
      const result = startGame(room, room.gameId);
      if (!result.ok) return fail(cb, result.error || '开战失败');
      ack(cb, { ok: true });
    });

    socket.on('room:rematch', (payload, cb) => {
      const seat = findSeat(socket);
      if (!seat) return fail(cb, '你不在房间里');
      const { room, player } = seat;
      if (room.phase !== 'over') return fail(cb, '现在不能再来一局');
      const players = playersOf(room);
      if (players.length !== 2) return fail(cb, '还差一位玩家');
      if (players.some((p) => !p.connected)) return fail(cb, '对手掉线了，等 TA 回来');
      player.rematch = true;
      const both = players.every((p) => p.rematch);
      if (both) {
        const gameId = room.gameId;
        const result = startGame(room, gameId);
        if (!result.ok) {
          player.rematch = false;
          emitRoom(room);
          return fail(cb, result.error || '重开失败');
        }
        return ack(cb, { ok: true, starting: true });
      }
      emitRoom(room);
      ack(cb, { ok: true, starting: false });
    });

    socket.on('room:toLobby', (payload, cb) => {
      const seat = findSeat(socket);
      if (!seat) return fail(cb, '你不在房间里');
      const { room } = seat;
      if (room.phase === 'playing') return fail(cb, '游戏进行中，先打完这一局');
      clearGameTimers(room);
      room.phase = 'waiting';
      resetGame(room);
      resetReady(room);
      emitRoom(room);
      ack(cb, { ok: true });
    });

    socket.on('room:leave', (payload, cb) => {
      leaveCurrent(socket, { reason: 'left' });
      ack(cb, { ok: true });
    });

    socket.on('game:input', (payload) => {
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return;
      const seat = findSeat(socket);
      if (!seat) return;
      const { room, slot } = seat;
      if (room.phase !== 'playing' || !room.game) return;
      if (clock() < room.startAt) return;
      try {
        room.game.input?.(slot, payload);
      } catch (err) {
        logger.error?.(`[room ${room.code}] 游戏 ${room.gameId} input 出错: ${err?.message || err}`);
      }
    });

    socket.on('disconnect', () => {
      const seat = findSeat(socket);
      if (!seat) return;
      const { room, player, slot } = seat;
      player.connected = false;
      player.socketId = null;
      player.ready = false;
      player.rematch = false;
      if (room.phase === 'playing') {
        abortGame(room, 'opponent-disconnected');
      } else if (room.phase === 'over') {
        emitRoom(room);
      } else {
        resetReady(room);
        emitRoom(room);
      }
      scheduleGrace(room, player);
    });
  });

  function roomSummary() {
    return {
      rooms: rooms.size,
      games: [...games.keys()],
      players: [...rooms.values()].reduce((sum, r) => sum + playersOf(r).length, 0),
    };
  }

  function close() {
    for (const room of rooms.values()) {
      clearGameTimers(room);
      for (const p of playersOf(room)) {
        if (p.graceTimer) clearTimeout(p.graceTimer);
      }
    }
    rooms.clear();
  }

  return { rooms, publicRoom, roomSummary, close, io };
}
