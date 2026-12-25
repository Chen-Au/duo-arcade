import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { io as Client } from 'socket.io-client';
import { startServer } from '../server/app.js';

const silentLogger = { log() {}, warn() {}, error() {} };

function makeSaveGame() {
  const def = {
    id: 'save-mock',
    title: '存档联调',
    tickRate: 30,
    create(ctx) {
      const saved = ctx.store?.get(1);
      const state = { count: Number(saved?.data?.count) || 0 };
      let finish = false;
      return {
        ctx,
        input(slot, payload) {
          if (!payload || typeof payload !== 'object') return;
          if (payload.type === 'add' && Number.isFinite(Number(payload.n))) {
            state.count += Math.max(0, Math.min(10, Math.floor(Number(payload.n))));
            ctx.store?.set(1, { count: state.count }, { title: '测试存档', subtitle: `count ${state.count}` });
          }
          if (payload.type === 'finish') finish = true;
        },
        tick() {},
        snapshot() {
          return { count: state.count, hasStore: Boolean(ctx.store), hasKey: Boolean(ctx.saveKey), save: { status: 'menu', slots: [] } };
        },
        snapshotFor(slot) {
          return {
            count: state.count,
            hasStore: Boolean(ctx.store),
            secret: slot === 0 ? 'only-p1' : 'only-p2',
            save: { status: 'menu', slots: [] },
          };
        },
        result() {
          if (!finish) return null;
          return {
            winner: null,
            reason: 'mock-coop',
            stats: { coop: true, title: '两人一起通关', summary: '通关啦', notes: ['测试记录 1', '测试记录 2'] },
          };
        },
      };
    },
  };
  return def;
}

function connectClient(url) {
  return new Promise((resolve, reject) => {
    const client = Client(url, { transports: ['websocket'], reconnection: false, forceNew: true, timeout: 4000 });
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

function waitFor(client, event, predicate = () => true, timeout = 5000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      client.off(event, onEvent);
      reject(new Error(`等待 ${event} 超时`));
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

test('房间注入 ctx.store：按双方 profileId 匹配同一份本地存档，重开可继续', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'duo-room-save-'));
  const saveFile = path.join(dir, 'saves.json');
  const server = await startServer({
    port: 0,
    host: '127.0.0.1',
    games: new Map([['save-mock', makeSaveGame()]]),
    preRollMs: 60,
    graceMs: 300,
    seed: 11,
    logger: silentLogger,
    saveFile,
  });
  const url = `http://127.0.0.1:${server.port}`;
  const a = await connectClient(url);
  const b = await connectClient(url);
  try {
    const created = await emitAck(a, 'room:create', { name: '甲', profileId: 'profile-aaa' });
    assert.equal(created.ok, true);
    const joined = await emitAck(b, 'room:join', { code: created.code, name: '乙', profileId: 'profile-bbb' });
    assert.equal(joined.ok, true);

    assert.equal((await emitAck(a, 'room:select', { gameId: 'save-mock' })).ok, true);
    assert.equal((await emitAck(a, 'room:ready', { ready: true })).ok, true);
    assert.equal((await emitAck(b, 'room:ready', { ready: true })).ok, true);

    const started = await emitAck(a, 'room:start', {});
    assert.equal(started.ok, true);

    const [stateA, stateB] = await Promise.all([
      waitFor(a, 'game:state', (s) => s && s.count === 0),
      waitFor(b, 'game:state', (s) => s && s.count === 0),
    ]);
    assert.equal(stateA.hasStore, true, '房间应把本地存档注入 ctx.store');
    assert.equal(stateA.secret, 'only-p1');
    assert.equal(stateB.secret, 'only-p2');
    assert.notEqual(stateA.secret, stateB.secret, '两边应拿到各自的私密快照');
    assert.equal(stateA.count, 0);
    assert.equal(stateB.count, 0);
    // 快照里的 save 自动带上双方昵称与玩家 ID（供存档菜单展示 / 复制）
    assert.deepEqual(stateA.save.identity.players, [
      { slot: 0, name: '甲', id: 'profile-aaa' },
      { slot: 1, name: '乙', id: 'profile-bbb' },
    ]);
    assert.deepEqual(stateB.save.identity.players.map((p) => p.id), ['profile-aaa', 'profile-bbb']);

    // A 加 2，触发存档；两边下一帧都看到 count=2
    a.emit('game:input', { type: 'add', n: 2 });
    const [afterAddA, afterAddB] = await Promise.all([
      waitFor(a, 'game:state', (s) => s && s.count === 2),
      waitFor(b, 'game:state', (s) => s && s.count === 2),
    ]);
    assert.equal(afterAddA.count, 2);
    assert.equal(afterAddB.count, 2);

    const dumped = server.saveStore.dump();
    const pairKeys = Object.keys(dumped.pairs);
    assert.equal(pairKeys.length, 1);
    assert.equal(pairKeys[0].length, 24);
    // 双方昵称 + 玩家 ID 随存档一起落盘
    assert.deepEqual(dumped.pairs[pairKeys[0]].players, [
      { slot: 0, name: '甲', id: 'profile-aaa' },
      { slot: 1, name: '乙', id: 'profile-bbb' },
    ]);
    const savedEntry = dumped.pairs[pairKeys[0]].games['save-mock']['1'];
    assert.equal(savedEntry.data.count, 2);
    assert.equal(savedEntry.meta.title, '测试存档');
    assert.equal(fs.existsSync(saveFile), true, '本地存档文件应落盘');

    // 结束：合作结算字段原样传给客户端
    const overA = waitFor(a, 'game:over', (o) => o.stats?.coop === true);
    const overB = waitFor(b, 'game:over', (o) => o.stats?.coop === true);
    a.emit('game:input', { type: 'finish' });
    const [oa, ob] = await Promise.all([overA, overB]);
    assert.equal(oa.winner, null);
    assert.equal(oa.stats.coop, true);
    assert.equal(oa.stats.title, '两人一起通关');
    assert.deepEqual(oa.stats.notes, ['测试记录 1', '测试记录 2']);
    assert.equal(ob.stats.title, '两人一起通关');

    // 双方再来一局：新实例从同一存档读取 count=2
    const restarted = waitFor(a, 'game:start', (p) => p.gameId === 'save-mock');
    const restartedB = waitFor(b, 'game:start', (p) => p.gameId === 'save-mock');
    assert.equal((await emitAck(a, 'room:rematch', {})).ok, true);
    assert.equal((await emitAck(b, 'room:rematch', {})).ok, true);
    await Promise.all([restarted, restartedB]);
    const [againA, againB] = await Promise.all([
      waitFor(a, 'game:state', (s) => s && s.count === 2),
      waitFor(b, 'game:state', (s) => s && s.count === 2),
    ]);
    assert.equal(againA.count, 2);
    assert.equal(againB.count, 2);

    // 换一个新房间，同样两个人仍能取到同一份存档（名字可不同）
    await emitAck(a, 'room:leave', {});
    await emitAck(b, 'room:leave', {});
    const created2 = await emitAck(a, 'room:create', { name: '换了个名字', profileId: 'profile-aaa' });
    assert.equal(created2.ok, true);
    assert.equal((await emitAck(b, 'room:join', { code: created2.code, name: '乙乙', profileId: 'profile-bbb' })).ok, true);
    assert.equal((await emitAck(a, 'room:select', { gameId: 'save-mock' })).ok, true);
    assert.equal((await emitAck(a, 'room:ready', { ready: true })).ok, true);
    assert.equal((await emitAck(b, 'room:ready', { ready: true })).ok, true);
    assert.equal((await emitAck(a, 'room:start', {})).ok, true);
    const stateNewRoom = await waitFor(a, 'game:state', (s) => s && s.count === 2);
    assert.equal(stateNewRoom.count, 2, '同一对 profileId 换房间后仍能续上本地存档');
    assert.deepEqual(stateNewRoom.save.identity.players, [
      { slot: 0, name: '换了个名字', id: 'profile-aaa' },
      { slot: 1, name: '乙乙', id: 'profile-bbb' },
    ], '换房间后身份信息显示当前昵称，但玩家 ID 仍是同一对');

    // 不同 profile 不会读到别人的存档
    const c = await connectClient(url);
    const d = await connectClient(url);
    try {
      const created3 = await emitAck(c, 'room:create', { name: '丙', profileId: 'profile-ccc' });
      assert.equal((await emitAck(d, 'room:join', { code: created3.code, name: '丁', profileId: 'profile-ddd' })).ok, true);
      assert.equal((await emitAck(c, 'room:select', { gameId: 'save-mock' })).ok, true);
      assert.equal((await emitAck(c, 'room:ready', { ready: true })).ok, true);
      assert.equal((await emitAck(d, 'room:ready', { ready: true })).ok, true);
      assert.equal((await emitAck(c, 'room:start', {})).ok, true);
      const fresh = await waitFor(c, 'game:state', (s) => s && s.count === 0);
      assert.equal(fresh.count, 0, '另一对玩家的存档应相互隔离');
    } finally {
      c.close();
      d.close();
    }
  } finally {
    a.close();
    b.close();
    await server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
