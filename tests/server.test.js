import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { io as Client } from 'socket.io-client';
import { startServer } from '../server/app.js';

const silentLogger = { log() {}, warn() {}, error() {} };

function makeMockGame() {
  const instances = [];
  const def = {
    id: 'mock-game',
    title: '测试机台',
    tickRate: 30,
    create(ctx) {
      const inst = {
        ctx,
        ticks: 0,
        inputs: [],
        winner: undefined,
        done: false,
        input(slot, payload) {
          this.inputs.push({ slot, payload });
          if (payload && payload.type === 'win') this.winner = slot;
          if (payload && payload.type === 'instant') {
            this.winner = slot;
            this.done = true;
          }
        },
        tick() {
          this.ticks += 1;
          if (this.ticks >= 5 && this.winner !== undefined) this.done = true;
        },
        snapshot() {
          return { ticks: this.ticks, winner: this.winner ?? null, inputs: this.inputs.length };
        },
        events() {
          return this.ticks === 1 ? [{ type: 'mock-event', n: 1 }] : [];
        },
        result() {
          if (!this.done) return null;
          return {
            winner: this.winner ?? 0,
            reason: 'mock-finished',
            stats: { summary: `${this.winner === 1 ? 0 : 1} : ${this.winner === 1 ? 1 : 0}`, rows: [{ label: '测试', p1: '1', p2: '0' }] },
          };
        },
      };
      instances.push(inst);
      return inst;
    },
  };
  return { def, instances };
}

async function startTestServer(extra = {}) {
  const mock = makeMockGame();
  const server = await startServer({
    port: 0,
    host: '127.0.0.1',
    games: new Map([['mock-game', mock.def]]),
    preRollMs: 80,
    graceMs: 260,
    seed: 7,
    logger: silentLogger,
    ...extra,
  });
  const url = `http://127.0.0.1:${server.port}`;
  return { server, url, mock };
}

function connectClient(url) {
  return new Promise((resolve, reject) => {
    const client = Client(url, {
      transports: ['websocket'],
      reconnection: false,
      forceNew: true,
      timeout: 4000,
    });
    const timer = setTimeout(() => {
      client.close();
      reject(new Error('连接超时'));
    }, 5000);
    client.once('connect', () => {
      clearTimeout(timer);
      resolve(client);
    });
    client.once('connect_error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

function waitFor(client, event, predicate = () => true, timeout = 5000, label = '') {  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      client.off(event, onEvent);
      reject(new Error(`等待 ${event}${label ? ` (${label})` : ''} 超时`));
    }, timeout);
    function onEvent(payload) {
      if (!predicate(payload)) return;
      clearTimeout(timer);
      client.off(event, onEvent);
      resolve(payload);
    }
    client.on(event, onEvent);
  });
}

function emitAck(client, event, payload = {}, timeout = 4000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${event} ack 超时`)), timeout);
    client.emit(event, payload, (res) => {
      clearTimeout(timer);
      resolve(res);
    });
  });
}

async function createAndJoin(url, names = ['甲', '乙']) {
  const a = await connectClient(url);
  const b = await connectClient(url);
  const created = await emitAck(a, 'room:create', { name: names[0] });
  assert.equal(created.ok, true);
  const joined = await emitAck(b, 'room:join', { code: created.code, name: names[1] });
  assert.equal(joined.ok, true);
  return { a, b, code: created.code, tokenA: created.token, tokenB: joined.token, slotA: created.slot, slotB: joined.slot };
}

test('完整房间流程：创建/加入/选游戏/准备/预卷/输入/结束/再来一局/回大厅/离开', async () => {
  const { server, url } = await startTestServer();
  let a;
  let b;
  try {
    const clients = await createAndJoin(url);
    a = clients.a;
    b = clients.b;
    const { code } = clients;
    assert.match(code, /^[A-Z0-9]{4}$/);

    // 非房主不能选游戏
    const notHostSelect = await emitAck(b, 'room:select', { gameId: 'mock-game' });
    assert.equal(notHostSelect.ok, false);

    // 房主选游戏，双方收到更新
    const updateAfterSelect = waitFor(a, 'room:update', (r) => r.gameId === 'mock-game');
    const selected = await emitAck(a, 'room:select', { gameId: 'mock-game' });
    assert.equal(selected.ok, true);
    await updateAfterSelect;

    // 准备：双方都要收到 ready 状态
    const readyUpdate = waitFor(a, 'room:update', (r) => r.players.filter((p) => p.ready).length === 2);
    assert.equal((await emitAck(a, 'room:ready', { ready: true })).ok, true);
    assert.equal((await emitAck(b, 'room:ready', { ready: true })).ok, true);
    await readyUpdate;

    // 非房主不能开战
    assert.equal((await emitAck(b, 'room:start', {})).ok, false);

    // 开战：两边都收到 game:start，预卷后才开始 tick
    const startA = waitFor(a, 'game:start', (p) => p.gameId === 'mock-game');
    const startB = waitFor(b, 'game:start', (p) => p.gameId === 'mock-game');
    const stateA = waitFor(a, 'game:state', (s) => s.ticks >= 1);
    const eventA = waitFor(a, 'game:event', (e) => e.type === 'mock-event');
    const overA = waitFor(a, 'game:over', (o) => o.winner !== undefined);
    const overB = waitFor(b, 'game:over', (o) => o.winner !== undefined);
    const started = await emitAck(a, 'room:start', {});
    assert.equal(started.ok, true);
    const [sa, sb] = await Promise.all([startA, startB]);
    assert.ok(sa.startAt > Date.now() - 10);
    assert.equal(sb.gameId, 'mock-game');
    assert.equal(sa.players.length, 2);

    const firstState = await stateA;
    assert.ok(firstState.ticks >= 1);
    assert.ok(typeof firstState.serverNow === 'number');
    const evt = await eventA;
    assert.equal(evt.n, 1);

    // 预卷后从 B 发送获胜输入；A 的输入应只带自己的 slot
    await new Promise((r) => setTimeout(r, 30));
    b.emit('game:input', { type: 'win' });
    a.emit('game:input', { type: 'win' });
    const [oa, ob] = await Promise.all([overA, overB]);
    // 谁先到服务器谁赢；至少收到一个合法 winner
    assert.equal(oa.winner, ob.winner);
    assert.ok(oa.winner === 0 || oa.winner === 1);
    assert.equal(oa.players.length, 2);
    assert.equal(oa.stats.summary.includes(':'), true);

    // 再来一局：两边都点后自动开始
    const rematchStartA = waitFor(a, 'game:start', (p) => p.gameId === 'mock-game');
    const rematchStartB = waitFor(b, 'game:start', (p) => p.gameId === 'mock-game');
    const firstRematch = await emitAck(a, 'room:rematch', {});
    assert.equal(firstRematch.ok, true);
    assert.equal(firstRematch.starting, false);
    const secondRematch = await emitAck(b, 'room:rematch', {});
    assert.equal(secondRematch.ok, true);
    assert.equal(secondRematch.starting, true);
    await Promise.all([rematchStartA, rematchStartB]);

    // 等待第二局结束（B 立刻认输式输入）
    await waitFor(a, 'game:state', (s) => s.ticks >= 1);
    b.emit('game:input', { type: 'instant' });
    const over2 = await waitFor(a, 'game:over', (o) => o.winner !== undefined);
    assert.equal(over2.winner, 1);

    // 回大厅
    const lobbyUpdateA = waitFor(a, 'room:update', (r) => r.phase === 'waiting');
    const lobbyUpdateB = waitFor(b, 'room:update', (r) => r.phase === 'waiting');
    assert.equal((await emitAck(a, 'room:toLobby', {})).ok, true);
    await Promise.all([lobbyUpdateA, lobbyUpdateB]);

    // 离开
    const leftNotice = waitFor(a, 'room:notice', (n) => n.type === 'opponent-left');
    const afterLeave = waitFor(a, 'room:update', (r) => r.players.length === 1);
    assert.equal((await emitAck(b, 'room:leave', {})).ok, true);
    await Promise.all([leftNotice, afterLeave]);
    const roomNow = await emitAck(a, 'room:resume', { code, token: clients.tokenA });
    assert.equal(roomNow.ok, true);
    assert.equal(roomNow.room.players.length, 1);
    assert.equal(roomNow.room.hostSlot, 0);
  } finally {
    try {
      a?.close();
      b?.close();
    } catch {
      /* ignore */
    }
    await server.close();
  }
});

test('断线重连：座位保留、重连后取消进行中的游戏并回到大厅', async () => {
  const { server, url, mock } = await startTestServer();
  let a;
  let b;
  let b2;
  try {
    const clients = await createAndJoin(url);
    a = clients.a;
    b = clients.b;
    const { code, tokenB } = clients;
    assert.equal((await emitAck(a, 'room:select', { gameId: 'mock-game' })).ok, true);
    await emitAck(a, 'room:ready', { ready: true });
    await emitAck(b, 'room:ready', { ready: true });

    const startA = waitFor(a, 'game:start');
    const startB = waitFor(b, 'game:start');
    const abortedA = waitFor(a, 'game:aborted', (p) => p.reason === 'opponent-disconnected');
    const abortedGame = await emitAck(a, 'room:start', {});
    assert.equal(abortedGame.ok, true);
    await Promise.all([startA, startB]);

    // B 断线：服务器中止游戏，A 等待重连
    const offlinePromise = waitFor(a, 'room:update', (r) => r.players.some((p) => !p.connected));
    b.disconnect();
    const [aborted, offlineUpdate] = await Promise.all([abortedA, offlinePromise]);
    assert.equal(aborted.gameId, 'mock-game');
    assert.equal(offlineUpdate.phase, 'waiting');

    // B 用旧 token 重连
    b2 = await connectClient(url);
    const onlinePromise = waitFor(a, 'room:update', (r) => r.players.length === 2 && r.players.every((p) => p.connected));
    const resumed = await emitAck(b2, 'room:resume', { code, token: tokenB });
    assert.equal(resumed.ok, true);
    assert.equal(resumed.slot, 1);
    assert.equal(resumed.room.phase, 'waiting');
    assert.equal(resumed.room.players.every((p) => p.connected), true);
    assert.equal(resumed.room.players.every((p) => !p.ready), true);

    // A 收到重连后的更新
    const onlineUpdate = await onlinePromise;
    assert.equal(onlineUpdate.phase, 'waiting');
  } finally {
    try {
      a?.close();
      b?.close();
      b2?.close();
    } catch {
      /* ignore */
    }
    await server.close();
  }
});

test('等待中掉线：超过宽限期后让出座位，新玩家可以加入', async () => {
  const { server, url } = await startTestServer();
  let a;
  let b;
  let c;
  try {
    const clients = await createAndJoin(url);
    a = clients.a;
    b = clients.b;
    const { code } = clients;
    const offlinePromise = waitFor(a, 'room:update', (r) => r.players.some((p) => !p.connected), 3000);
    const timeoutPromise = waitFor(a, 'room:notice', (n) => n.type === 'opponent-timeout', 3000);
    const singleUpdatePromise = waitFor(a, 'room:update', (r) => r.players.length === 1, 3000);
    b.disconnect();
    await offlinePromise;
    const timeoutNotice = await timeoutPromise;
    assert.ok(timeoutNotice.name);
    await singleUpdatePromise;

    c = await connectClient(url);
    const joined = await emitAck(c, 'room:join', { code, name: '丙' });
    assert.equal(joined.ok, true);
    assert.equal(joined.slot, 1);
    const roomNow = await emitAck(c, 'room:resume', { code, token: joined.token });
    assert.equal(roomNow.ok, true);
    assert.equal(roomNow.room.players.length, 2);
  } finally {
    try {
      a?.close();
      b?.close();
      c?.close();
    } catch {
      /* ignore */
    }
    await server.close();
  }
});

test('时钟同步与非法输入防护', async () => {
  const { server, url } = await startTestServer();
  let a;
  try {
    a = await connectClient(url);
    const before = Date.now();
    const res = await emitAck(a, 'clock:sync', { t0: before });
    const after = Date.now();
    assert.ok(res.t1 >= before && res.t1 <= after + 20);
    // 未入房 / 非法 payload 不应导致服务器异常
    a.emit('game:input', null);
    a.emit('game:input', 'nope');
    a.emit('room:ready', { ready: true });
    a.emit('room:leave');
    const health = await fetch(`${url}/api/health`).then((r) => r.json());
    assert.equal(health.ok, true);
    assert.equal(health.rooms, 0);
  } finally {
    try {
      a?.close();
    } catch {
      /* ignore */
    }
    await server.close();
  }
});

async function occupyLocalPort() {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const blocker = net.createServer();
    await new Promise((resolve, reject) => {
      blocker.once('error', reject);
      blocker.listen(0, '127.0.0.1', resolve);
    });
    const port = blocker.address().port;
    if (port < 65500) return { blocker, port };
    await new Promise((resolve) => blocker.close(resolve));
  }
  throw new Error('找不到合适的测试端口');
}

test('端口被占用时自动顺延，并在实际端口提供接口与联机服务', async () => {
  const { blocker, port: busyPort } = await occupyLocalPort();
  const mock = makeMockGame();
  let server;
  let a;
  try {
    server = await startServer({
      port: busyPort,
      host: '127.0.0.1',
      games: new Map([['mock-game', mock.def]]),
      preRollMs: 30,
      graceMs: 100,
      logger: silentLogger,
    });
    assert.equal(server.requestedPort, busyPort);
    assert.ok(server.port > busyPort && server.port <= busyPort + 20, `实际端口 ${server.port} 应顺延`);
    assert.equal(server.localUrl, `http://localhost:${server.port}`);

    const info = await fetch(`http://127.0.0.1:${server.port}/api/info`).then((r) => r.json());
    assert.equal(info.port, server.port);
    const health = await fetch(`http://127.0.0.1:${server.port}/api/health`).then((r) => r.json());
    assert.equal(health.ok, true);
    assert.ok(health.games.includes('mock-game'));

    // 顺延端口上的 Socket.IO 必须可用
    a = await connectClient(`http://127.0.0.1:${server.port}`);
    const created = await emitAck(a, 'room:create', { name: '甲' });
    assert.equal(created.ok, true);
    assert.match(created.code, /^[A-Z0-9]{4}$/);
  } finally {
    try {
      a?.close();
    } catch {
      /* ignore */
    }
    try {
      await server?.close();
    } catch {
      /* ignore */
    }
    await new Promise((resolve) => blocker.close(resolve));
  }
});

test('首选端口空闲时保持原端口', async () => {
  const probe = net.createServer();
  await new Promise((resolve, reject) => {
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', resolve);
  });
  const freePort = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));

  const mock = makeMockGame();
  let server;
  try {
    server = await startServer({
      port: freePort,
      host: '127.0.0.1',
      games: new Map([['mock-game', mock.def]]),
      preRollMs: 20,
      graceMs: 100,
      logger: silentLogger,
    });
    assert.equal(server.requestedPort, freePort);
    assert.equal(server.port, freePort);
    const info = await fetch(`http://127.0.0.1:${freePort}/api/info`).then((r) => r.json());
    assert.equal(info.port, freePort);
  } finally {
    try {
      await server?.close();
    } catch {
      /* ignore */
    }
  }
});
