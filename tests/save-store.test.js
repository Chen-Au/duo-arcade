import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSaveStore, createMemorySaveStore, MAX_DATA_BYTES } from '../server/saveStore.js';

function tmpFile(name = 'saves.json') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'duo-save-test-'));
  return path.join(dir, name);
}

test('存档仓库：按 pair/game 隔离，读写删与元信息完整', () => {
  const store = createMemorySaveStore();
  const a = store.scope('star-isles', 'pair_aaaa');
  const b = store.scope('star-isles', 'pair_bbbb');
  const otherGame = store.scope('neon-duo', 'pair_aaaa');

  assert.deepEqual(a.list(), []);
  assert.equal(a.get(1), null);

  const r1 = a.set(1, { island: 2, stars: 5 }, { title: '第 2 座星屿', subtitle: '星屑 5/9' });
  assert.equal(r1.ok, true);
  assert.ok(r1.updatedAt > 0);
  const rec = a.get(1);
  assert.equal(rec.data.island, 2);
  assert.equal(rec.meta.title, '第 2 座星屿');
  assert.equal(a.list().length, 1);
  assert.equal(a.list()[0].slot, 1);
  assert.equal('data' in a.list()[0], false, '列表不应包含整份 data');

  // 另一个 pair / 另一个游戏互不可见
  assert.deepEqual(b.list(), []);
  assert.equal(b.get(1), null);
  assert.deepEqual(otherGame.list(), []);

  // 覆盖
  assert.equal(a.set(1, { island: 3, stars: 7 }, { title: '第 3 座星屿' }).ok, true);
  assert.equal(a.get(1).data.island, 3);
  assert.equal(a.list().length, 1);

  // 第二个槽
  assert.equal(a.set(2, { island: 1, stars: 1 }).ok, true);
  assert.deepEqual(a.list().map((s) => s.slot), [1, 2]);

  // 删除
  const del = a.delete(1);
  assert.equal(del.ok, true);
  assert.equal(del.removed, true);
  assert.equal(a.get(1), null);
  assert.deepEqual(a.list().map((s) => s.slot), [2]);
  assert.equal(a.delete(1).removed, false);
});

test('存档仓库：非法槽位/超大内容/非 JSON 数据被拒绝', () => {
  const store = createMemorySaveStore();
  const s = store.scope('star-isles', 'pair_aaaa');
  for (const slot of [0, 4, -1, 1.5, 'x', null, undefined]) {
    assert.equal(s.set(slot, { a: 1 }).ok, false, `slot=${slot}`);
    assert.equal(s.delete(slot).ok, false, `slot=${slot}`);
  }
  assert.equal(s.get(0), null);

  const huge = { text: 'x'.repeat(MAX_DATA_BYTES + 100) };
  const res = s.set(1, huge);
  assert.equal(res.ok, false);
  assert.match(res.error, /过大/);
  assert.equal(s.get(1), null);

  const cyclic = {};
  cyclic.self = cyclic;
  assert.equal(s.set(2, cyclic).ok, false);

  assert.equal(s.set(3, { ok: true }, 'bad-meta').ok, false);
  assert.equal(s.set(3, { ok: true }, { title: 'ok' }).ok, true);
  assert.equal(s.get(3).meta.title, 'ok');

  assert.throws(() => store.scope('Bad Game!', 'pair_aaaa'), /invalid gameId/);
  assert.throws(() => store.scope('star-isles', 'bad pair key'), /invalid pairKey/);
});

test('存档仓库：写入本地文件后重启仍可读取，坏文件安全退回空存档', () => {
  const file = tmpFile();
  const store = createSaveStore({ file, now: () => 1700000000000 });
  const scope = store.scope('neon-duo', 'pair_file');

  assert.equal(scope.set(2, { stage: 4, badges: [1, 2] }, { title: '第 4 关', subtitle: '徽章 2/3' }).ok, true);
  assert.equal(fs.existsSync(file), true);

  // 新实例重新读取，模拟服务器重启
  const reopened = createSaveStore({ file });
  const rec = reopened.scope('neon-duo', 'pair_file').get(2);
  assert.equal(rec.data.stage, 4);
  assert.deepEqual(rec.data.badges, [1, 2]);
  assert.equal(rec.meta.title, '第 4 关');
  assert.equal(rec.updatedAt, 1700000000000);

  // 另一个游戏看不到
  assert.deepEqual(reopened.scope('star-isles', 'pair_file').list(), []);

  // 删除后重新打开也为空
  assert.equal(reopened.scope('neon-duo', 'pair_file').delete(2).ok, true);
  const reopened2 = createSaveStore({ file });
  assert.equal(reopened2.scope('neon-duo', 'pair_file').get(2), null);

  // 坏文件：安全退回空，不崩
  fs.writeFileSync(file, '{broken json', 'utf8');
  const warnings = [];
  const tolerant = createSaveStore({ file, logger: { warn: (m) => warnings.push(m), error() {} } });
  assert.deepEqual(tolerant.scope('neon-duo', 'pair_file').list(), []);
  assert.equal(warnings.length, 1);
});

test('存档主人：双方昵称与玩家 ID 随存档落盘，改昵称后更新名称、保留同一 ID', () => {
  const file = tmpFile();
  const identityA = [
    { slot: 0, name: '阿电', profileId: 'duo_aaa111' },
    { slot: 1, name: '小霓', profileId: 'duo_bbb222' },
  ];
  const store = createSaveStore({ file, now: () => 1700000000000 });
  const scoped = store.scope('star-isles', 'pair_owner', { players: identityA });
  assert.equal(scoped.set(1, { island: 0, stars: 2 }, { title: '第 1 座 · 潮灯屿' }).ok, true);

  const pair = store.dump().pairs.pair_owner;
  assert.deepEqual(pair.players, [
    { slot: 0, name: '阿电', id: 'duo_aaa111' },
    { slot: 1, name: '小霓', id: 'duo_bbb222' },
  ]);
  assert.equal(pair.createdAt, 1700000000000);
  assert.equal(pair.playersUpdatedAt, 1700000000000);

  // 重启后仍能从文件读回双方 ID
  const reopened = createSaveStore({ file });
  assert.deepEqual(reopened.dump().pairs.pair_owner.players.map((p) => p.id), ['duo_aaa111', 'duo_bbb222']);
  assert.equal(reopened.scope('star-isles', 'pair_owner').get(1).data.stars, 2);

  // 同一对玩家改了昵称再存档：名称更新，ID 不变
  const renamed = reopened.scope('star-isles', 'pair_owner', {
    players: [
      { slot: 0, name: '阿电改名了', profileId: 'duo_aaa111' },
      { slot: 1, name: '小霓改名了', profileId: 'duo_bbb222' },
    ],
  });
  assert.equal(renamed.set(1, { island: 1, stars: 4 }, { title: '第 2 座' }).ok, true);
  const pair2 = createSaveStore({ file }).dump().pairs.pair_owner;
  assert.deepEqual(pair2.players, [
    { slot: 0, name: '阿电改名了', id: 'duo_aaa111' },
    { slot: 1, name: '小霓改名了', id: 'duo_bbb222' },
  ]);

  // 没有 profileId（隐私模式等）时，不应把 undefined/null 写进 ID
  const noIds = createMemorySaveStore();
  const s2 = noIds.scope('neon-duo', 'pair_noid', {
    players: [
      { slot: 0, name: '甲', profileId: '' },
      { slot: 1, name: '乙' },
    ],
  });
  assert.equal(s2.set(1, { stage: 0 }).ok, true);
  assert.deepEqual(noIds.dump().pairs.pair_noid.players, [
    { slot: 0, name: '甲', id: '' },
    { slot: 1, name: '乙', id: '' },
  ]);
});

test('存档仓库：file=null 时纯内存，不创建文件；写入返回 updatedAt', () => {
  const store = createSaveStore({ file: null, now: () => 123456789 });
  assert.equal(store.file, null);
  const s = store.scope('dumpling-home', 'pair_mem');
  const r = s.set(1, { day: 3 }, { title: '第 1 周 · 第 3 天' });
  assert.equal(r.ok, true);
  assert.equal(r.updatedAt, 123456789);
  assert.equal(s.get(1).updatedAt, 123456789);
});
