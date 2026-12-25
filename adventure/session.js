// 万物皆可借 / BORROWED WONDERS · 联机会话层（壳层所有）
// ---------------------------------------------------------------------------
// 复用现有双人电玩街房间协议（server/roomManager.js，不改 server）：
//   C→S: room:create {name} / room:join {code,name} / room:resume {code,token} / room:ready {ready}
//        room:select {gameId} / room:start / room:toLobby / room:rematch / room:leave
//        game:input {type,...} / clock:sync {t0}
//   S→C: room:update / room:notice / game:start / game:state / game:event / game:over / game:aborted
//        session:replaced / clock:sync ack
// 房间固定两人：slot 0 = 小取(P1/房主)，slot 1 = 小予(P2)。房主房主自动选台，双方入座自动 ready，房主出发。
// 本文件不碰 DOM；对 UI 只通过 handlers 回调 + 方法返回结果。
//
// 导出：
//   GAME_ID, CHARACTERS, cleanCode, characterFor, readStoredSession, createLanSession, fetchLanInfo
//   createLanSession({ urlRoom, handlers, ioFactory }) -> session
// ---------------------------------------------------------------------------

export const GAME_ID = 'borrowed-wonders';

export const CHARACTERS = Object.freeze([
  Object.freeze({ slot: 0, name: '小取', p: 'P1', role: '借物学徒', power: '借', color: '#ff5c8a', ink: '#ff9cc0' }),
  Object.freeze({ slot: 1, name: '小予', p: 'P2', role: '赠物学徒', power: '予', color: '#3ee6ff', ink: '#8df2ff' }),
]);

/** 服务端暗号字母表（与 roomManager 一致，去掉 0/O/1/I） */
export const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

const SESSION_KEY = 'bw-adventure-session-v1';
const CODE_RE = /^[A-Z0-9]{4}$/;

export function cleanCode(raw) {
  return String(raw == null ? '' : raw)
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .replace(/[01IO]/g, '')
    .slice(0, 4);
}

export function characterFor(slot) {
  return CHARACTERS[Number(slot) === 1 ? 1 : 0];
}

/** 读取本标签页上次留下的房间会话（sessionStorage；刷新后可自动回到房间） */
export function readStoredSession() {
  try {
    if (typeof sessionStorage === 'undefined') return null;
    const raw = sessionStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const data = JSON.parse(raw);
    if (!data || typeof data !== 'object') return null;
    const code = cleanCode(data.code);
    const token = typeof data.token === 'string' ? data.token.slice(0, 200) : '';
    const slot = data.slot === 1 ? 1 : 0;
    if (!CODE_RE.test(code) || !token) return null;
    return { code, token, slot };
  } catch {
    return null;
  }
}

function writeStoredSession(session) {
  try {
    if (typeof sessionStorage === 'undefined') return;
    sessionStorage.setItem(SESSION_KEY, JSON.stringify({ code: session.code, token: session.token, slot: session.slot }));
  } catch {
    /* 私隐模式等忽略 */
  }
}

function clearStoredSession() {
  try {
    if (typeof sessionStorage !== 'undefined') sessionStorage.removeItem(SESSION_KEY);
  } catch {
    /* ignore */
  }
}

export async function fetchLanInfo(timeoutMs = 2500) {
  try {
    if (typeof fetch !== 'function') return null;
    const ctl = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = ctl ? setTimeout(() => ctl.abort(), timeoutMs) : null;
    const res = await fetch('/api/info', { cache: 'no-store', signal: ctl ? ctl.signal : undefined });
    if (timer) clearTimeout(timer);
    if (!res.ok) return null;
    const data = await res.json();
    return data && typeof data === 'object' ? data : null;
  } catch {
    return null;
  }
}

/**
 * 创建局域网会话。
 * handlers（都可选）：
 *   boot({auto:'none'|'resume'|'join'|'join-failed', room?, code?, error?})  首次连接后的自动引导结果
 *   connection(connected:boolean)
 *   room(room)           每次 room:update
 *   notice(notice)       room:notice
 *   game-start(payload)  game:start
 *   state(snapshot)      game:state
 *   event(evt)           game:event
 *   over(result)         game:over
 *   aborted(payload)     game:aborted
 *   replaced()           session:replaced（另一个窗口接管了座位）
 *   session-lost(error)  重连后座位失效 / 被替换
 *   error({message, fatal})
 */
export function createLanSession(options = {}) {
  const handlers = options.handlers && typeof options.handlers === 'object' ? options.handlers : {};
  const urlRoom = cleanCode(options.urlRoom || '');
  const ioFactory =
    typeof options.ioFactory === 'function'
      ? options.ioFactory
      : () => (typeof window !== 'undefined' && typeof window.io === 'function' ? window.io : null);

  let socket = null;
  let connected = false;
  let destroyed = false;
  let booted = false;
  let clockOffset = 0;
  let syncing = false;
  let clockTimer = null;
  let lastBootSig = '';

  const state = {
    code: '',
    token: '',
    slot: 0,
    room: null,
    inRoom: false,
  };

  const emit = (name, ...args) => {
    const fn = handlers[name];
    if (typeof fn !== 'function') return;
    try {
      fn(...args);
    } catch (err) {
      console.warn(`[adventure-session] handler "${name}" 出错:`, err && err.message ? err.message : err);
    }
  };

  function serverNow() {
    return Date.now() + clockOffset;
  }

  function rawSend(event, payload) {
    if (!socket || !connected) return false;
    try {
      socket.emit(event, payload);
      return true;
    } catch {
      return false;
    }
  }

  /** 带超时的 ack 请求；永远 resolve 成 {ok:false,error}，不会抛。 */
  function request(event, payload = {}, timeoutMs = 6000) {
    return new Promise((resolve) => {
      if (!socket || !connected) {
        resolve({ ok: false, error: '还没连上服务器，稍等一下再试' });
        return;
      }
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        resolve({ ok: false, error: '服务器没有回应，请再试一次' });
      }, timeoutMs);
      try {
        socket.emit(event, payload, (res) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(res && typeof res === 'object' ? res : { ok: false, error: '服务器没有回应' });
        });
      } catch {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve({ ok: false, error: '发送失败，请再试一次' });
        }
      }
    });
  }

  async function syncClock() {
    if (!socket || !connected || syncing || destroyed) return;
    syncing = true;
    try {
      const samples = [];
      for (let i = 0; i < 3; i += 1) {
        const t0 = Date.now();
        const res = await new Promise((resolve) => {
          let done = false;
          const timer = setTimeout(() => {
            if (done) return;
            done = true;
            resolve(null);
          }, 900);
          try {
            socket.emit('clock:sync', { t0 }, (r) => {
              if (done) return;
              done = true;
              clearTimeout(timer);
              resolve(r && typeof r === 'object' ? r : null);
            });
          } catch {
            clearTimeout(timer);
            resolve(null);
          }
        });
        if (res && Number.isFinite(Number(res.t1))) {
          const t2 = Date.now();
          const rtt = t2 - t0;
          samples.push({ rtt, offset: Number(res.t1) + rtt / 2 - t2 });
        }
        if (i < 2) await new Promise((r) => setTimeout(r, 70));
      }
      if (samples.length) {
        samples.sort((a, b) => a.rtt - b.rtt);
        clockOffset = samples[0].offset;
      }
    } finally {
      syncing = false;
    }
  }

  function adoptSession({ code, token, slot, room }) {
    state.code = cleanCode(code);
    state.token = String(token || '');
    state.slot = slot === 1 ? 1 : 0;
    state.room = room && typeof room === 'object' ? room : state.room;
    state.inRoom = Boolean(state.code && state.token);
    if (state.inRoom) writeStoredSession(state);
  }

  function clearSessionLocal() {
    state.code = '';
    state.token = '';
    state.slot = 0;
    state.room = null;
    state.inRoom = false;
    clearStoredSession();
  }

  /* --------------------------- 房间操作 --------------------------- */

  async function createRoom() {
    if (state.inRoom) return { ok: false, error: '你已经在房间里了，先离开当前房间' };
    const res = await request('room:create', { name: CHARACTERS[0].name });
    if (!res || !res.ok) return { ok: false, error: (res && res.error) || '开房失败，请再试一次' };
    adoptSession({ code: res.code, token: res.token, slot: res.slot, room: res.room });
    if (state.room) emit('room', state.room);
    return { ok: true, room: state.room, code: state.code, slot: state.slot };
  }

  async function joinRoom(rawCode) {
    const code = cleanCode(rawCode);
    if (!CODE_RE.test(code)) return { ok: false, error: '暗号是 4 位字母或数字，再核对一下' };
    if (state.inRoom) return { ok: false, error: '你已经在房间里了，先离开当前房间' };
    const res = await request('room:join', { code, name: CHARACTERS[1].name });
    if (!res || !res.ok) return { ok: false, error: (res && res.error) || '没能进房间，再试一次' };
    adoptSession({ code: res.code, token: res.token, slot: res.slot, room: res.room });
    if (state.room) emit('room', state.room);
    return { ok: true, room: state.room, code: state.code, slot: state.slot };
  }

  async function resumeWith(stored) {
    const res = await request('room:resume', { code: stored.code, token: stored.token }, 5000);
    if (!res || !res.ok) return { ok: false, error: (res && res.error) || '这个座位已经失效了' };
    adoptSession({ code: res.code || stored.code, token: stored.token, slot: res.slot, room: res.room });
    if (state.room) emit('room', state.room);
    return { ok: true, room: state.room, slot: state.slot };
  }

  async function resumeRoom() {
    const stored = state.inRoom ? { code: state.code, token: state.token } : readStoredSession();
    if (!stored) return { ok: false, error: '没有可恢复的房间' };
    return resumeWith(stored);
  }

  async function selectGame(gameId = GAME_ID) {
    return request('room:select', { gameId: String(gameId) });
  }

  async function ready(value = true) {
    return request('room:ready', { ready: Boolean(value) });
  }

  async function start() {
    return request('room:start', {});
  }

  async function toLobby() {
    return request('room:toLobby', {});
  }

  async function rematch() {
    return request('room:rematch', {});
  }

  async function leave() {
    if (!state.inRoom && !socket) {
      clearSessionLocal();
      return { ok: true };
    }
    if (state.inRoom) {
      rawSend('room:leave', {});
      // 小延迟让 leave 先于断开落地
      await new Promise((r) => setTimeout(r, 30));
    }
    emit('room', null);
    clearSessionLocal();
    return { ok: true };
  }

  function sendInput(payload) {
    if (!payload || typeof payload !== 'object') return false;
    return rawSend('game:input', payload);
  }

  /* --------------------------- 首次引导 / 自动加入 --------------------------- */

  async function boot() {
    const stored = readStoredSession();
    const sig = `${urlRoom}|${stored ? stored.code : ''}`;
    if (sig === lastBootSig) return;
    lastBootSig = sig;
    // 1) 同一标签页有房间会话：优先续座（刷新/重连不丢座位）
    if (stored && stored.code && (!urlRoom || stored.code === urlRoom)) {
      const r = await resumeWith(stored);
      if (r.ok) {
        emit('boot', { auto: 'resume', room: state.room, code: state.code, slot: state.slot });
        return;
      }
      clearSessionLocal();
    }
    // 2) URL 带 ?room=CODE：自动加入；失败则把错误交给 UI 重试
    if (urlRoom) {
      const r = await joinRoom(urlRoom);
      if (r.ok) {
        emit('boot', { auto: 'join', room: state.room, code: state.code, slot: state.slot });
        return;
      }
      emit('boot', { auto: 'join-failed', code: urlRoom, error: r.error || '加入失败' });
      return;
    }
    emit('boot', { auto: 'none' });
  }

  /* --------------------------- 连接 --------------------------- */

  function connect() {
    if (socket || destroyed) return;
    const io = ioFactory();
    if (!io) {
      emit('connection', false);
      emit('error', { message: '联机脚本没有加载成功，请刷新页面重试', fatal: true });
      return;
    }
    try {
      socket = io({
        autoConnect: true,
        reconnection: true,
        reconnectionAttempts: Infinity,
        reconnectionDelay: 500,
        reconnectionDelayMax: 2600,
        timeout: 8000,
        transports: ['websocket', 'polling'],
      });
    } catch {
      emit('connection', false);
      emit('error', { message: '连接服务器失败，请稍后重试', fatal: true });
      return;
    }

    socket.on('connect', () => {
      connected = true;
      emit('connection', true);
      syncClock();
      if (!clockTimer) {
        clockTimer = setInterval(() => {
          if (connected && !destroyed) syncClock();
        }, 20000);
      }
      if (!booted) {
        booted = true;
        boot();
      } else if (state.inRoom) {
        // 断线重连：先尝试回座
        resumeWith({ code: state.code, token: state.token }).then((r) => {
          if (!r.ok) {
            const err = r.error || '座位已失效';
            clearSessionLocal();
            emit('session-lost', err);
          }
        });
      }
    });

    socket.on('disconnect', () => {
      connected = false;
      emit('connection', false);
    });
    socket.on('connect_error', () => {
      connected = false;
      emit('connection', false);
    });
    socket.on('session:replaced', () => {
      clearSessionLocal();
      emit('replaced');
      emit('session-lost', '你在另一个窗口进入了这个房间');
    });
    socket.on('room:update', (room) => {
      if (!room || typeof room !== 'object') return;
      state.room = room;
      if (state.inRoom && room.code && cleanCode(room.code) !== state.code) {
        // 理论上不会发生；以服务端为准
        state.code = cleanCode(room.code);
      }
      emit('room', room);
    });
    socket.on('room:notice', (notice) => {
      if (notice && typeof notice === 'object') emit('notice', notice);
    });
    socket.on('game:start', (payload) => {
      if (payload && typeof payload === 'object') emit('game-start', payload);
    });
    socket.on('game:state', (snapshot) => {
      if (snapshot && typeof snapshot === 'object') emit('state', snapshot);
    });
    socket.on('game:event', (evt) => {
      if (evt && typeof evt === 'object') emit('event', evt);
    });
    socket.on('game:over', (result) => {
      if (result && typeof result === 'object') emit('over', result);
    });
    socket.on('game:aborted', (payload) => {
      emit('aborted', payload && typeof payload === 'object' ? payload : {});
    });
  }

  function disconnect() {
    if (destroyed) return;
    destroyed = true;
    if (clockTimer) clearInterval(clockTimer);
    clockTimer = null;
    if (socket) {
      try {
        socket.removeAllListeners();
        socket.disconnect();
      } catch {
        /* ignore */
      }
      socket = null;
    }
    connected = false;
  }

  return {
    connect,
    disconnect,
    createRoom,
    joinRoom,
    resumeRoom,
    selectGame,
    ready,
    start,
    toLobby,
    rematch,
    leave,
    sendInput,
    syncClock,
    serverNow,
    // 只读状态
    getRoom: () => state.room,
    getMySlot: () => state.slot,
    getCode: () => state.code,
    getToken: () => state.token,
    isHost: () => Boolean(state.room && state.room.hostSlot === state.slot),
    isConnected: () => connected,
    isInRoom: () => state.inRoom,
    isDestroyed: () => destroyed,
    getState: () => ({ code: state.code, slot: state.slot, inRoom: state.inRoom, connected, clockOffset }),
  };
}

export default { GAME_ID, CHARACTERS, CODE_ALPHABET, cleanCode, characterFor, readStoredSession, createLanSession, fetchLanInfo };
