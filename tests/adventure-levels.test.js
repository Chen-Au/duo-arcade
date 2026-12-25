// 《万物皆可借》BORROWED WONDERS — 真实关卡数据与自动通关测试（level-dev）
// 1) 静态校验：三幕结构、坐标口径、可达性、星屑/星门/小游戏/终章四灯、SOLUTION 覆盖；
// 2) 动态校验：用真实 sim + 只发正常 input 的 bot 按 SOLUTION 从第一幕打到 complete（9/9 星屑）。
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  ACTS,
  MINIGAME,
  SOLUTION,
  SOLUTION_META,
  STAR_IDS,
  STAR_LAMPS,
  TOTAL_STARS,
} from '../public/adventure/shared/levels.js';
import {
  ACT_STORIES,
  BARKS,
  CHAPTER,
  CHARACTERS,
  ENDING_STORY,
  HELP,
  MINIGAME_STORY,
  PROLOGUE,
  RESULT_STORY,
  formatLine,
  getActStory,
  getCharacter,
  speakerName,
} from '../public/adventure/shared/story.js';
import { createSimulation, TUNING } from '../public/adventure/shared/sim.js';

const DT = 1000 / 60;
const EPS = 1e-6;
const HALF_R = TUNING.PLAYER_RADIUS;
const BODY = TUNING.BODY_CENTER;

/* ------------------------------ 静态工具 ------------------------------ */
function platformTop(p) {
  return p.y + p.h / 2;
}
function insideXZ(p, x, z, pad = 0) {
  return Math.abs(x - p.x) <= p.w / 2 + pad && Math.abs(z - p.z) <= p.d / 2 + pad;
}
/** 点 (x,z) 正下方最高的平台顶面（找不到返回 null） */
function supportTop(act, x, z) {
  let best = null;
  for (const p of act.platforms) {
    if (!insideXZ(p, x, z, 0.01)) continue;
    const top = platformTop(p);
    if (best == null || top > best) best = top;
  }
  return best;
}
function platformById(act, id) {
  return act.platforms.find((p) => p.id === id) || null;
}
function receiverById(act, id) {
  return act.receivers.find((r) => r.id === id) || null;
}
function aabb(r) {
  return {
    minX: r.x - r.w / 2,
    maxX: r.x + r.w / 2,
    minY: r.y - r.h / 2,
    maxY: r.y + r.h / 2,
    minZ: r.z - r.d / 2,
    maxZ: r.z + r.d / 2,
  };
}
/** 身体中心到 AABB 表面的距离 */
function distBodyToBox(bx, by, bz, box) {
  const cx = Math.max(box.minX, Math.min(bx, box.maxX));
  const cy = Math.max(box.minY, Math.min(by, box.maxY));
  const cz = Math.max(box.minZ, Math.min(bz, box.maxZ));
  return Math.hypot(bx - cx, by - cy, bz - cz);
}
/** 身体中心到点的距离 */
function distBodyToPoint(bx, by, bz, pt) {
  return Math.hypot(bx - pt.x, by - pt.y, bz - pt.z);
}
/** 收集某个平台/所有平台顶面作为站位时，P2 到接收器初始 AABB 的最小距离 */
function minReceiverReach(act, receiver) {
  const box = aabb(receiver);
  let best = Infinity;
  let at = null;
  for (const p of act.platforms) {
    const top = platformTop(p);
    const minX = p.x - p.w / 2 + 0.3;
    const maxX = p.x + p.w / 2 - 0.3;
    const minZ = p.z - p.d / 2 + 0.3;
    const maxZ = p.z + p.d / 2 - 0.3;
    if (minX > maxX || minZ > maxZ) continue;
    // 在平台范围内取 5×5 网格 + 接收器中心在平台上的投影（避免采样太稀漏掉弹跳板这种小目标）
    const xs = new Set();
    const zs = new Set();
    for (let i = 0; i < 5; i += 1) {
      xs.add(minX + ((maxX - minX) * i) / 4);
      zs.add(minZ + ((maxZ - minZ) * i) / 4);
    }
    xs.add(Math.max(minX, Math.min(receiver.x, maxX)));
    zs.add(Math.max(minZ, Math.min(receiver.z, maxZ)));
    for (const x of xs) {
      for (const z of zs) {
        const d = distBodyToBox(x, top + BODY, z, box);
        if (d < best) {
          best = d;
          at = { x, y: top, z };
        }
      }
    }
  }
  return { d: best, at };
}

/* ================================================================== *
 * 1. 结构 / 数据完整性
 * ================================================================== */
test('三幕结构：借物铺(浮力) → 浮空夜市(弹力+滑力+小游戏) → 星光钟楼(磁力+终章)', () => {
  assert.equal(ACTS.length, 3);
  assert.deepEqual(ACTS.map((a) => a.id), ['shop', 'market', 'tower']);
  assert.deepEqual(ACTS.map((a) => a.theme), ['shop', 'market', 'tower']);
  assert.deepEqual(ACTS.map((a) => a.no), [1, 2, 3]);
  for (const a of ACTS) {
    assert.ok(a.title && a.en, `${a.id} 需要标题`);
    assert.ok(a.bounds.xMax > a.bounds.xMin && a.bounds.zMax > a.bounds.zMin);
    assert.equal(a.spawns.length, 2);
    assert.ok(a.checkpoints.length >= 2, `${a.id} 至少 2 个检查点`);
    assert.ok(a.collectibles.length === 3, `${a.id} 应有 3 枚星屑`);
    assert.ok(a.platforms.length >= 4);
  }
  // 星门链：shop → market → tower；第三幕无门
  assert.equal(ACTS[0].doors.length, 1);
  assert.equal(ACTS[0].doors[0].toAct, 1);
  assert.equal(ACTS[1].doors.length, 1);
  assert.equal(ACTS[1].doors[0].toAct, 2);
  assert.equal(ACTS[2].doors.length, 0);
  // 星屑总数
  assert.equal(TOTAL_STARS, 9);
  assert.equal(STAR_IDS.length, 9);
  assert.equal(new Set(STAR_IDS).size, 9);
  assert.deepEqual(ACTS.map((a) => a.collectibles.map((c) => c.id)), [
    ['shop-star-1', 'shop-star-2', 'shop-star-3'],
    ['market-star-1', 'market-star-2', 'market-star-3'],
    ['tower-star-1', 'tower-star-2', 'tower-star-3'],
  ]);
});

test('id 唯一、物性合法、接收器 kind/finale、锚点仅第三幕、世界边界覆盖所有平台/门/星屑', () => {
  const ids = new Set();
  const uniq = (id, what) => {
    assert.equal(typeof id, 'string');
    assert.ok(id.length > 0, `${what} 缺 id`);
    assert.ok(!ids.has(id), `id 重复: ${id}（${what}）`);
    ids.add(id);
  };
  const PROPS = ['float', 'bounce', 'slick', 'magnet'];
  for (const a of ACTS) {
    for (const p of a.platforms) uniq(p.id, `${a.id} platform`);
    for (const s of a.sources) {
      uniq(s.id, `${a.id} source`);
      assert.ok(PROPS.includes(s.prop), `非法 prop ${s.prop}`);
      assert.ok(s.label && s.visual);
    }
    for (const r of a.receivers) {
      uniq(r.id, `${a.id} receiver`);
      assert.ok(PROPS.includes(r.accepts));
      assert.ok(['rise', 'slide', 'magnet', 'bouncePad', 'star'].includes(r.kind));
      assert.ok(r.w > 0 && r.h > 0 && r.d > 0);
      assert.ok(r.durationMs >= 0);
      assert.ok(r.label);
      if (r.kind === 'star') {
        assert.equal(r.finale, true, '星灯需 finale:true');
        assert.equal(r.solid, false, '星灯不碰撞');
      }
    }
    for (const d of a.doors) uniq(d.id, `${a.id} door`);
    for (const c of a.collectibles) uniq(c.id, `${a.id} collectible`);
    for (const an of a.anchors) uniq(an.id, `${a.id} anchor`);
    for (const c of a.checkpoints) uniq(c.id, `${a.id} checkpoint`);
    for (const h of a.hints || []) uniq(h.id, `${a.id} hint`);
    for (const l of a.landmarks || []) uniq(l.id, `${a.id} landmark`);

    // 所有可站立平台在 bounds 内（允许 0.5m 装饰边缘）
    for (const p of a.platforms) {
      assert.ok(p.x - p.w / 2 >= a.bounds.xMin - 0.5, `${p.id} 超出 xMin`);
      assert.ok(p.x + p.w / 2 <= a.bounds.xMax + 0.5, `${p.id} 超出 xMax`);
      assert.ok(p.z - p.d / 2 >= a.bounds.zMin - 0.5, `${p.id} 超出 zMin`);
      assert.ok(p.z + p.d / 2 <= a.bounds.zMax + 0.5, `${p.id} 超出 zMax`);
      assert.ok(platformTop(p) > a.bounds.killY, `${p.id} 顶面应高于 killY`);
    }
    for (const c of a.collectibles) {
      assert.ok(c.x >= a.bounds.xMin && c.x <= a.bounds.xMax, `${c.id} 超出 x`);
      assert.ok(c.z >= a.bounds.zMin && c.z <= a.bounds.zMax, `${c.id} 超出 z`);
    }
    for (const d of a.doors) {
      assert.ok(d.x >= a.bounds.xMin && d.x <= a.bounds.xMax);
      assert.ok(d.z >= a.bounds.zMin && d.z <= a.bounds.zMax);
      assert.equal(d.toAct, a.no, `${a.id} 门应指向下一幕`);
    }
  }
  // 锚点只在第三幕
  assert.equal(ACTS[0].anchors.length, 0);
  assert.equal(ACTS[1].anchors.length, 0);
  assert.ok(ACTS[2].anchors.length >= 1);
  // 各幕的新物性源
  const propsOf = (a) => new Set(a.sources.map((s) => s.prop));
  assert.ok(propsOf(ACTS[0]).has('float') && propsOf(ACTS[0]).has('bounce'), '第一幕需要浮力+弹力源');
  assert.ok(propsOf(ACTS[1]).has('bounce') && propsOf(ACTS[1]).has('slick'), '第二幕需要弹力+滑力源');
  assert.deepEqual([...propsOf(ACTS[2])].sort(), ['bounce', 'float', 'magnet', 'slick'], '第三幕需要四性源');
  // 接收器物性覆盖
  const acceptsOf = (a) => new Set(a.receivers.map((r) => r.accepts));
  assert.ok(acceptsOf(ACTS[0]).has('float') && acceptsOf(ACTS[0]).has('bounce'));
  assert.ok(acceptsOf(ACTS[1]).has('bounce') && acceptsOf(ACTS[1]).has('slick'));
  assert.deepEqual([...acceptsOf(ACTS[2])].sort(), ['bounce', 'float', 'magnet', 'slick']);
});

test('出生点 / 检查点 / postSpawns / 小游戏出生点都站在实地上，y=脚底=平台顶面', () => {
  for (const a of ACTS) {
    for (let slot = 0; slot < 2; slot += 1) {
      const sp = a.spawns[slot];
      const top = supportTop(a, sp.x, sp.z);
      assert.ok(top != null, `${a.id} 出生点 (${sp.x},${sp.z}) 下方无平台`);
      assert.ok(Math.abs(sp.y - top) <= 0.05, `${a.id} 出生点 y=${sp.y} 应为平台顶面 ${top}`);
      // 不能嵌在其它碰撞体里（除脚下平台）
      for (const p of a.platforms) {
        if (platformTop(p) <= top + 0.05) continue;
        if (!insideXZ(p, sp.x, sp.z, HALF_R)) continue;
        assert.ok(p.y - p.h / 2 >= sp.y + TUNING.PLAYER_HEIGHT, `${a.id} 出生点被 ${p.id} 压住`);
      }
      for (const r of a.receivers) {
        if (!r.solid) continue;
        const b = aabb(r);
        const inside = sp.x + HALF_R > b.minX && sp.x - HALF_R < b.maxX && sp.z + HALF_R > b.minZ && sp.z - HALF_R < b.maxZ && sp.y + TUNING.PLAYER_HEIGHT > b.minY && sp.y < b.maxY;
        assert.equal(inside, false, `${a.id} 出生点嵌在接收器 ${r.id} 里`);
      }
    }
    for (const cp of a.checkpoints) {
      const top = supportTop(a, cp.x, cp.z);
      assert.ok(top != null, `${a.id} 检查点 ${cp.id} 下方无平台`);
      assert.ok(Math.abs(cp.y - top) <= 0.05, `${cp.id} y=${cp.y} 应为平台顶面 ${top}`);
      for (const key of ['spawn0', 'spawn1']) {
        if (!cp[key]) continue;
        const s = cp[key];
        const t = supportTop(a, s.x, s.z);
        assert.ok(t != null, `${cp.id}.${key} 下方无平台`);
        assert.ok(Math.abs(s.y - t) <= 0.05, `${cp.id}.${key} y=${s.y} 应为平台顶面 ${t}`);
      }
    }
  }
  // 小游戏 spawns / postSpawns
  const mg = MINIGAME;
  const market = ACTS[1];
  const arena = platformById(market, 'market-arena');
  assert.ok(arena, '球场地面应写进 platforms');
  assert.equal(platformTop(arena), 0);
  for (const s of mg.spawns) {
    assert.ok(insideXZ(arena, s.x, s.z, -0.2), '小游戏出生点应在球场内');
    assert.ok(Math.abs(s.y - platformTop(arena)) <= 0.05, '小游戏出生点 y=脚底=球场顶面');
  }
  for (const s of mg.postSpawns) {
    const top = supportTop(market, s.x, s.z);
    assert.ok(top != null, 'postSpawns 必须在实地上');
    assert.ok(Math.abs(s.y - top) <= 0.05, `postSpawns y=${s.y} 应为平台顶面 ${top}`);
    assert.ok(Math.abs(s.x - mg.trigger.x) > 0.01 || Math.abs(s.z - mg.trigger.z) > 0.01);
  }
});

/* ================================================================== *
 * 2. 可达性 / 谜题静态检查
 * ================================================================== */
test('第一幕：云桥升到位补上缺口；弹跳板落点正对高架；两人都能从地面弹上高架', () => {
  const a = ACTS[0];
  const cloud = receiverById(a, 'shop-cloud-bridge');
  const floorA = platformById(a, 'shop-floor-a');
  const floorB = platformById(a, 'shop-floor-b');
  const shelf = platformById(a, 'shop-high-shelf');
  assert.ok(cloud && floorA && floorB && shelf);
  // 缺口：floorA 结束 x=12，floorB 开始 x=17
  const gapStart = floorA.x + floorA.w / 2;
  const gapEnd = floorB.x - floorB.w / 2;
  assert.ok(gapEnd - gapStart > 3.5, '第一幕缺口应超过普通单跳距离，必须靠云桥');
  // 云桥最终位置：顶面=地板顶面，横跨缺口并搭在两侧
  const finalCx = cloud.x + cloud.move.x;
  const finalCy = cloud.y + cloud.move.y;
  const finalTop = finalCy + cloud.h / 2;
  assert.ok(Math.abs(finalTop - platformTop(floorA)) <= 0.02, '云桥顶面应=地板顶面');
  const bx0 = finalCx - cloud.w / 2;
  const bx1 = finalCx + cloud.w / 2;
  assert.ok(bx0 < gapStart - 0.1, '云桥应搭上左侧地板');
  assert.ok(bx1 > gapEnd + 0.1, '云桥应搭上右侧地板');
  assert.ok(cloud.d >= 3, '云桥宽度应足够两人并行');
  // 初始位置在 killY 以下：掉进缺口会重生，不能踩在沉底的云桥上绕过谜题
  const initTop = cloud.y + cloud.h / 2;
  assert.ok(initTop < a.bounds.killY, `云桥初始顶面 ${initTop} 应低于 killY=${a.bounds.killY}，防止踩桥绕路`);
  assert.ok(initTop < platformTop(floorA) - 0.3, '云桥初始应沉在缺口下方');
  // 弹跳板：与地板齐平
  const pad = receiverById(a, 'shop-bounce-pad');
  assert.ok(pad);
  assert.equal(pad.kind, 'bouncePad');
  assert.ok(Math.abs(pad.y + pad.h / 2 - platformTop(floorB)) <= 0.02, '弹跳板顶面应与地板齐平');
  // 从弹跳板起跳（13.6 m/s，g=24）落到高架顶面 2.4 时，落点应在高架范围内
  const v = TUNING.BOUNCE_PAD_V;
  const g = 24;
  const hShelf = platformTop(shelf) - platformTop(floorB);
  const disc = v * v - 2 * g * hShelf;
  assert.ok(disc > 0, '弹跳板应能弹到高架高度');
  const tLand = (v + Math.sqrt(disc)) / g;
  // 最早在弹跳板左缘前 0.34m 触发（玩家半径），落点范围按 触发点 + 5.4*tLand 估算
  const triggerX = pad.x - pad.w / 2 - HALF_R;
  const landX = triggerX + TUNING.MOVE_SPEED * tLand;
  assert.ok(landX > shelf.x - shelf.w / 2 + 0.1 && landX < shelf.x + shelf.w / 2 - 0.1, `弹跳落点 x=${landX.toFixed(2)} 应落在高架上`);
  // 星门在高架上，两人能同时站进 r
  const door = a.doors[0];
  const topAtDoor = supportTop(a, door.x, door.z);
  assert.ok(topAtDoor != null);
  assert.ok(Math.abs(topAtDoor - platformTop(shelf)) <= 0.02, '星门应位于高架上');
  assert.ok(Math.abs(door.y - (topAtDoor + 1.5)) <= 1.0, '门中心高度应在脚底上方约 1.5m');
  assert.ok(door.r >= 2.6, '门半径要能容纳两人');
  // 星门附近两个站位都在门半径内
  for (const z of [-0.6, 0.6]) {
    const d = Math.hypot(door.x - (door.x - 0.8), door.z - z);
    assert.ok(d <= door.r, '两人站位应在门半径内');
  }
  assert.ok(Math.abs(cloud.move.y) > 0.2 && cloud.durationMs > 0, '云桥需要升移动画');
});

test('第二幕：弹跳板→高台/冰台；冰桥滑到位补上缺口；小游戏触发走廊与球场字段正确', () => {
  const a = ACTS[1];
  const mg = MINIGAME;
  // 弹跳板 1：布丁板（岛 A 齐平）→ 高台 top 2.0
  const pad1 = receiverById(a, 'market-pad-1');
  const upper = platformById(a, 'market-upper');
  const islandA = platformById(a, 'market-island-a');
  assert.ok(pad1 && upper && islandA);
  assert.ok(Math.abs(pad1.y + pad1.h / 2 - platformTop(islandA)) <= 0.02, '布丁弹跳板应与岛 A 齐平');
  const v = TUNING.BOUNCE_PAD_V;
  const g = 24;
  const landX = (pad, targetTop, floorTop) => {
    const h = targetTop - floorTop;
    const t = (v + Math.sqrt(v * v - 2 * g * h)) / g;
    return pad.x - pad.w / 2 - HALF_R + TUNING.MOVE_SPEED * t;
  };
  const l1 = landX(pad1, platformTop(upper), platformTop(islandA));
  assert.ok(l1 > upper.x - upper.w / 2 + 0.1 && l1 < upper.x + upper.w / 2 - 0.1, `布丁弹跳落点 x=${l1.toFixed(2)} 应落在高台`);
  // 弹跳板 2：蘑菇板（岛 B 齐平）→ 冰台 top 1.8
  const pad2 = receiverById(a, 'market-pad-2');
  const ledge = platformById(a, 'market-ice-ledge');
  const islandB = platformById(a, 'market-island-b');
  assert.ok(pad2 && ledge && islandB);
  assert.ok(Math.abs(pad2.y + pad2.h / 2 - platformTop(islandB)) <= 0.02, '蘑菇弹跳板应与岛 B 齐平');
  const l2 = landX(pad2, platformTop(ledge), platformTop(islandB));
  assert.ok(l2 > ledge.x - ledge.w / 2 + 0.1 && l2 < ledge.x + ledge.w / 2 - 0.1, `蘑菇弹跳落点 x=${l2.toFixed(2)} 应落在冰台`);
  // 冰台 z 范围要覆盖弹跳板 z（否则落空）
  assert.ok(pad2.z >= ledge.z - ledge.d / 2 && pad2.z <= ledge.z + ledge.d / 2, '蘑菇弹跳板 z 应落在冰台宽度内');
  // 冰桥：最终补上岛 B(x 36) → 岛 C1(x 43.5) 的缺口
  const ice = receiverById(a, 'market-ice-bridge');
  const c1 = platformById(a, 'market-island-c1');
  assert.ok(ice && c1);
  const gapStart = islandB.x + islandB.w / 2;
  const gapEnd = c1.x - c1.w / 2;
  assert.ok(gapEnd - gapStart > 5, '冰桥缺口应明显大于普通单跳');
  const finalTop = ice.y + ice.move.y + ice.h / 2;
  assert.ok(Math.abs(finalTop - platformTop(islandB)) <= 0.02, '冰桥最终顶面应=岛 B 顶面');
  assert.ok(ice.x + ice.move.x - ice.w / 2 < gapStart - 0.1, '冰桥最终应搭上岛 B');
  assert.ok(ice.x + ice.move.x + ice.w / 2 > gapEnd + 0.1, '冰桥最终应搭上岛 C1');
  assert.ok(ice.durationMs >= 1000, '冰桥应有明显滑动时间');
  // 冰桥初始顶面低于 killY：掉进缺口会重生，不能踩初始冰桥绕过谜题
  assert.ok(ice.y + ice.h / 2 < a.bounds.killY, '冰桥初始顶面应低于 killY，防止踩桥绕路');
  // 冰台到冰桥控制点的会合：冰台可跳回岛 B（下方就是岛 B）
  const dropX = ledge.x;
  const dropZ = ledge.z - ledge.d / 2 - 0.2;
  assert.ok(insideXZ(islandB, dropX, dropZ, 0), '冰台下方应是岛 B（可跳回会合）');
  // 小游戏字段
  assert.equal(mg.act, 1);
  assert.ok(mg.trigger && Number.isFinite(mg.trigger.x) && Number.isFinite(mg.trigger.z) && mg.trigger.r > 0);
  assert.ok(mg.arena.xMax > mg.arena.xMin && mg.arena.zMax > mg.arena.zMin);
  for (const side of ['left', 'right']) {
    const goal = mg.goals[side];
    assert.ok(goal && goal.r > 0);
    assert.ok(goal.x - goal.r >= mg.arena.xMin - 0.01 && goal.x + goal.r <= mg.arena.xMax + 0.01, `${side} 门应在 arena 内`);
    assert.ok(goal.z - goal.r >= mg.arena.zMin - 0.01 && goal.z + goal.r <= mg.arena.zMax + 0.01, `${side} 门应在 arena 内`);
  }
  assert.ok(mg.goals.left.x < mg.goals.right.x, '左门在左、右门在右');
  assert.equal(mg.winScore, 2);
  assert.equal(mg.durationMs, 50000);
  assert.equal(mg.introMs, 3000);
  assert.ok(mg.endHoldMs >= 2000);
  assert.ok(mg.ballRadius >= 0.6 && mg.ballRadius <= 1.2);
  // 球场地面覆盖 arena
  const arena = platformById(a, 'market-arena');
  assert.ok(arena);
  assert.ok(arena.x - arena.w / 2 <= mg.arena.xMin + 0.01 && arena.x + arena.w / 2 >= mg.arena.xMax - 0.01, '球场平台应覆盖 arena x');
  assert.ok(arena.z - arena.d / 2 <= mg.arena.zMin + 0.01 && arena.z + arena.d / 2 >= mg.arena.zMax - 0.01, '球场平台应覆盖 arena z');
  // trigger 在走廊平台上、postSpawns 在实地上、postCheckpoint 指向球后检查点
  const neck = platformById(a, 'market-neck');
  assert.ok(neck && insideXZ(neck, mg.trigger.x, mg.trigger.z, 0), 'trigger 应在走廊平台上');
  assert.ok(neck.d / 2 < mg.trigger.r + 0.6, '走廊宽度应让 trigger 难以绕过');
  assert.equal(a.checkpoints[mg.postCheckpoint].id, 'market-cp-4');
  for (const s of mg.postSpawns) {
    assert.ok(supportTop(a, s.x, s.z) != null);
    assert.ok(Math.hypot(s.x - mg.trigger.x, s.z - mg.trigger.z) > mg.trigger.r - 0.1, 'postSpawns 尽量在 trigger 外');
  }
  // 星门在 postSpawns 附近
  const door = a.doors[0];
  for (const s of mg.postSpawns) {
    assert.ok(Math.hypot(s.x - door.x, s.z - door.z) <= door.r, '球后站位应在星门半径内');
  }
});

test('第三幕：磁吸铁桥落位补缺口；弹跳板→中层；浮力/磁力缺口可跨；四星灯 P2 都够得到且间距≥2m', () => {
  const a = ACTS[2];
  const bridge = receiverById(a, 'tower-metal-bridge');
  const start = platformById(a, 'tower-start');
  const mid = platformById(a, 'tower-mid');
  assert.ok(bridge && start && mid);
  const gapStart = start.x + start.w / 2;
  const gapEnd = mid.x - mid.w / 2;
  assert.ok(gapEnd - gapStart > 3.5, '第三幕缺口应超过普通单跳');
  const finalTop = bridge.y + bridge.move.y + bridge.h / 2;
  assert.ok(Math.abs(finalTop - platformTop(start)) <= 0.02, '铁桥最终顶面应=起点层顶面');
  assert.ok(bridge.x + bridge.move.x - bridge.w / 2 < gapStart - 0.1, '铁桥应搭上起点层');
  assert.ok(bridge.x + bridge.move.x + bridge.w / 2 > gapEnd + 0.1, '铁桥应搭上中层');
  // 初始悬空：底 > 玩家身高，玩家可从下方走过；P2 在地面够得到
  assert.ok(bridge.y - bridge.h / 2 > TUNING.PLAYER_HEIGHT + 0.2, '悬空铁桥底部应高于玩家，避免挡路');
  // 弹跳板 → 上层
  const pad = receiverById(a, 'tower-pad');
  const upper = platformById(a, 'tower-upper');
  assert.ok(pad && upper);
  assert.ok(Math.abs(pad.y + pad.h / 2 - platformTop(mid)) <= 0.02, '弹跳板应与中层齐平');
  const v = TUNING.BOUNCE_PAD_V;
  const g = 24;
  const hUp = platformTop(upper) - platformTop(mid);
  const tLand = (v + Math.sqrt(v * v - 2 * g * hUp)) / g;
  const landX = pad.x - pad.w / 2 - HALF_R + TUNING.MOVE_SPEED * tLand;
  assert.ok(landX > upper.x - upper.w / 2 + 0.1 && landX < upper.x + upper.w / 2 - 0.1, `弹跳落点 x=${landX.toFixed(2)} 应落在上层`);
  // 上层 → 钟楼顶：缺口 4.6m，浮力单跳可达（9.24 m/s 起跳、重力 10.08、水平 5.4）
  const top = platformById(a, 'tower-top');
  assert.ok(top);
  const gap2 = top.x - top.w / 2 - (upper.x + upper.w / 2);
  assert.ok(gap2 > 3.5 && gap2 < 6, `上层到钟楼顶缺口 ${gap2.toFixed(2)}m 应在浮力射程内且普通跳够不到`);
  const vf = TUNING.JUMP_V * 1.1;
  const gf = 24 * 0.42;
  const rise = platformTop(top) - platformTop(upper);
  const disc = vf * vf - 2 * gf * rise;
  assert.ok(disc > 0);
  const tf = (vf + Math.sqrt(disc)) / gf;
  const floatReach = TUNING.MOVE_SPEED * tf;
  assert.ok(floatReach > gap2 + 0.6, `浮力滑翔射程 ${floatReach.toFixed(2)}m 应明显大于缺口 ${gap2.toFixed(2)}m`);
  // 普通跳（不借助浮力）够不到缺口
  const vn = TUNING.JUMP_V;
  const gn = 24;
  const tn = (vn + Math.sqrt(vn * vn - 2 * gn * rise)) / gn;
  assert.ok(TUNING.MOVE_SPEED * tn < gap2, '普通跳不应直接跨过第三幕缺口');
  // 锚点：站上层边缘不在 9m 内（安全），跳到钟楼顶方向进入 9m 内可被拉
  const anchor = a.anchors[0];
  const edgeX = upper.x + upper.w / 2 - 0.1;
  const distEdge = Math.hypot(anchor.x - edgeX, anchor.z - 0);
  assert.ok(distEdge > 9, `站上层边缘到锚点 ${distEdge.toFixed(2)}m 应 >9m（避免站定就被吸走）`);
  const landOnTop = anchor.x; // 磁力会把人拉到锚点附近（停止距离 0.85）
  assert.ok(landOnTop > top.x - top.w / 2 + 0.8 && landOnTop < top.x + top.w / 2, '锚点应位于钟楼顶上方，被吸过去能落顶');
  // 四盏星灯
  const lamps = a.receivers.filter((r) => r.kind === 'star' && r.finale === true);
  assert.equal(lamps.length, 4);
  assert.deepEqual(lamps.map((r) => r.accepts).sort(), ['bounce', 'float', 'magnet', 'slick']);
  assert.deepEqual(STAR_LAMPS, lamps.map((r) => r.id));
  assert.equal(a.finale.lampIds.length, 4);
  assert.deepEqual([...a.finale.lampIds].sort(), lamps.map((r) => r.id).sort());
  // 灯间距 ≥2m
  for (let i = 0; i < lamps.length; i += 1) {
    for (let j = i + 1; j < lamps.length; j += 1) {
      const d = Math.hypot(lamps[i].x - lamps[j].x, lamps[i].z - lamps[j].z);
      assert.ok(d >= 2, `星灯 ${lamps[i].id}/${lamps[j].id} 间距 ${d} 应 ≥2m`);
    }
    // P2 站在钟楼顶（同一 x,z）到灯 AABB 的距离应 ≤3.2
    const topAt = supportTop(a, lamps[i].x, lamps[i].z);
    assert.ok(topAt != null, '星灯下方应有可站平台');
    const d = distBodyToBox(lamps[i].x, topAt + BODY, lamps[i].z, aabb(lamps[i]));
    assert.ok(d <= 3.0, `P2 到 ${lamps[i].id} 距离 ${d.toFixed(2)} 应 ≤3.2`);
    assert.ok(lamps[i].y - lamps[i].h / 2 <= topAt + 2.4, '星灯别放太高');
  }
  // 四性源都能被 P1 借到（身体中心到源中心 ≤2.6）
  const topSrc = a.sources.filter((s) => s.id.startsWith('tower-final-'));
  assert.equal(topSrc.length, 4);
  for (const s of topSrc) {
    const t = supportTop(a, s.x, s.z);
    assert.ok(t != null, `${s.id} 下方应有平台`);
    const d = distBodyToPoint(s.x, t + BODY, s.z, s);
    assert.ok(d <= 2.5, `${s.id} 到 P1 身体中心 ${d.toFixed(2)} 应 ≤2.6`);
  }
  // 钟楼顶起点检查点存在
  assert.ok(a.checkpoints.some((cp) => Math.abs(cp.y - platformTop(top)) < 0.01 && insideXZ(top, cp.x, cp.z, 0)));
});

test('P1 源 / P2 接收器 / 星屑：全部在判定范围内（含边距）', () => {
  for (const a of ACTS) {
    // 源：站在其正下方平台（或最近平台）时，身体中心到源 ≤2.5（留 0.1 余量）
    for (const s of a.sources) {
      const t = supportTop(a, s.x, s.z);
      let best = null;
      if (t != null) best = distBodyToPoint(s.x, t + BODY, s.z, s);
      // 若源在平台外/边缘，尝试所有平台顶面
      for (const p of a.platforms) {
        const top = platformTop(p);
        const x = Math.max(p.x - p.w / 2 + 0.2, Math.min(s.x, p.x + p.w / 2 - 0.2));
        const z = Math.max(p.z - p.d / 2 + 0.2, Math.min(s.z, p.z + p.d / 2 - 0.2));
        const d = distBodyToPoint(x, top + BODY, z, s);
        if (best == null || d < best) best = d;
      }
      assert.ok(best != null && best <= 2.5, `${s.id} 距离 ${best == null ? 'N/A' : best.toFixed(2)} 应 ≤2.6（留余量）`);
    }
    // 接收器：P2 站在某个平台顶面时，身体中心到其初始 AABB 表面 ≤3.1
    for (const r of a.receivers) {
      const { d, at } = minReceiverReach(a, r);
      assert.ok(d <= 3.1, `${r.id} 初始位置 P2 最近可达 ${d.toFixed(2)}m（应在 ${JSON.stringify(at)} 附近 ≤3.2）`);
    }
    // 星屑：站到正下方平台顶面，身体中心到星屑 ≤ r+0.25
    for (const c of a.collectibles) {
      const top = supportTop(a, c.x, c.z);
      assert.ok(top != null, `${c.id} 下方应有平台`);
      const d = distBodyToPoint(c.x, top + BODY, c.z, c);
      assert.ok(d <= c.r + 0.25, `${c.id} 站在平台上的距离 ${d.toFixed(2)} 应 ≤ r+0.3=${(c.r + 0.3).toFixed(2)}`);
      assert.ok(c.y > top + 0.2, `${c.id} 应在平台上方（视觉上悬空）`);
    }
  }
});

test('门与检查点：每幕 2+ 检查点、门 y 与脚底差 ≤2.5、检查点顺序覆盖路线', () => {
  for (const a of ACTS) {
    assert.ok(a.checkpoints.length >= 2);
    for (let i = 1; i < a.checkpoints.length; i += 1) {
      assert.ok(a.checkpoints[i].x >= a.checkpoints[i - 1].x - 0.01, `${a.id} 检查点应按前进方向排列`);
    }
    // 起点检查点 = 出生点附近
    const cp0 = a.checkpoints[0];
    for (const sp of a.spawns) {
      assert.ok(Math.hypot(sp.x - cp0.x, sp.z - cp0.z) <= cp0.r + 0.01, '出生点应在第一个检查点内');
    }
    for (const d of a.doors) {
      const top = supportTop(a, d.x, d.z);
      assert.ok(top != null, '门下方应有平台');
      assert.ok(Math.abs(top - d.y) <= 2.4, '门中心与脚底高差应 ≤2.5');
      // 两个站位（z ±0.6）在门内
      for (const z of [-0.6, 0.6]) {
        assert.ok(Math.hypot(d.x - (d.x - 0.8), d.z - z) <= d.r, '两人站位应在门半径内');
      }
      assert.ok(a.checkpoints.some((cp) => Math.hypot(cp.x - d.x, cp.z - d.z) <= 3.5), '门前应有检查点，避免长距离重走');
    }
  }
});

/* ================================================================== *
 * 3. SOLUTION 覆盖检查
 * ================================================================== */
test('SOLUTION：三幕脚本齐全、原语合法、P1 覆盖全部 9 枚星屑、每幕包含门/关键动作', () => {
  const allowed = new Set(['goto', 'jump', 'ability', 'cycle', 'select', 'interact', 'wait', 'move']);
  assert.deepEqual(Object.keys(SOLUTION).sort(), ['0', '1', '2']);
  assert.equal(SOLUTION_META.stars[0].length + SOLUTION_META.stars[1].length + SOLUTION_META.stars[2].length, 9);
  for (const key of ['0', '1', '2']) {
    const steps = SOLUTION[key];
    assert.ok(Array.isArray(steps) && steps.length > 10, `SOLUTION[${key}] 步骤过少`);
    for (const st of steps) {
      assert.ok(allowed.has(st.do), `未知原语 ${st.do}`);
      assert.ok(st.slot === 0 || st.slot === 1 || st.do === 'wait');
      if (st.do === 'goto') {
        assert.ok(Number.isFinite(st.x) && Number.isFinite(st.z));
        assert.ok(st.x >= ACTS[Number(key)].bounds.xMin && st.x <= ACTS[Number(key)].bounds.xMax, `goto x=${st.x} 越界（act ${key}）`);
        assert.ok(st.z >= ACTS[Number(key)].bounds.zMin && st.z <= ACTS[Number(key)].bounds.zMax, `goto z=${st.z} 越界（act ${key}）`);
      }
      if (st.do === 'select') assert.ok(['float', 'bounce', 'slick', 'magnet'].includes(st.prop));
      if (st.do === 'wait') assert.ok(st.ms > 0);
    }
    // 每幕星屑都被 P1 的 goto 覆盖（XZ 距离 ≤0.45）
    for (const cid of SOLUTION_META.stars[key]) {
      const star = ACTS[Number(key)].collectibles.find((c) => c.id === cid);
      assert.ok(star, `找不到星屑 ${cid}`);
      const covered = steps.some((st) => st.do === 'goto' && st.slot === 0 && Math.hypot(st.x - star.x, st.z - star.z) <= 0.45);
      assert.ok(covered, `SOLUTION[${key}] 未覆盖星屑 ${cid} (${star.x},${star.z})`);
    }
  }
  // 前两幕都有双人 interact；第三幕没有 interact
  assert.ok(SOLUTION[0].filter((s) => s.do === 'interact').length === 2, '第一幕需两人推门');
  assert.ok(SOLUTION[1].filter((s) => s.do === 'interact').length === 2, '第二幕需两人推门');
  assert.equal(SOLUTION[2].filter((s) => s.do === 'interact').length, 0);
  // 第三幕包含四性 select + 四盏灯 ability（P2）
  for (const prop of ['float', 'bounce', 'slick', 'magnet']) {
    assert.ok(SOLUTION[2].some((s) => s.do === 'select' && s.prop === prop), `第三幕应 select ${prop}`);
  }
  assert.ok(SOLUTION[2].some((s) => s.do === 'jump' && s.slot === 0), '第三幕需要跳跃跨缺口');
});

/* ================================================================== *
 * 4. 动态自动通关（真实 sim + 正常 input）
 * ================================================================== */
function createBot(sim, solution, { dt = DT, maxTicks = 30000 } = {}) {
  const queue = [];
  for (const key of Object.keys(solution).sort((a, b) => Number(a) - Number(b))) {
    for (const st of solution[key]) queue.push(st);
  }
  let qi = 0;
  let elapsed = 0;
  let best = Infinity;
  let noProg = 0;
  let hop = false;
  let hopAt = 0;
  let phaseTicks = 0;
  const events = [];
  const move = (slot, x, z) => sim.input(slot, { type: 'move', x, z });
  const stopAll = () => {
    move(0, 0, 0);
    move(1, 0, 0);
  };
  const detail = () => {
    const s = sim.snapshot();
    return `step#${qi} ${JSON.stringify(queue[qi] ?? null)} act=${s.act} phase=${s.phase} t=${s.t} players=${JSON.stringify(
      s.players.map((p) => ({ s: p.slot, x: +p.x.toFixed(2), y: +p.y.toFixed(2), z: +p.z.toFixed(2), g: p.onGround, eff: p.effect?.prop ?? null, resp: p.respawning })),
    )} bag=${JSON.stringify(s.bag)} sel=${s.selected} stars=${s.stars} receivers=${JSON.stringify(s.receivers.map((r) => ({ id: r.id, a: r.active, x: +r.x.toFixed(2), y: +r.y.toFixed(2), z: +r.z.toFixed(2) })))} mini=${s.mini ? JSON.stringify({ phase: s.mini.phase, scores: s.mini.scores, ball: s.mini.ball }) : null}`;
  };
  function steer(slot, tx, tz, tol = 0.12) {
    const p = sim.snapshot().players[slot];
    const dx = tx - p.x;
    const dz = tz - p.z;
    const d = Math.hypot(dx, dz);
    if (d <= tol) {
      move(slot, 0, 0);
      return 0;
    }
    const scale = Math.min(1, Math.max(0.3, d / 0.9));
    move(slot, (dx / d) * scale, (dz / d) * scale);
    return d;
  }
  /** 小游戏策略：P2 去球场角落待着，P1 追球撞向右侧球门 */
  function playMinigame() {
    const s = sim.snapshot();
    const mini = s.mini;
    if (!mini) return;
    if (mini.phase === 'play') {
      const a = ACTS[1];
      const arena = platformById(a, 'market-arena');
      const parkX = arena.x - arena.w / 2 + 1.6;
      const parkZ = arena.z + arena.d / 2 - 1.4;
      steer(1, parkX, parkZ, 0.3);
      steer(0, mini.ball.x, mini.ball.z, 0.02);
    } else {
      stopAll();
    }
  }
  function finishStep() {
    qi += 1;
    elapsed = 0;
    best = Infinity;
    noProg = 0;
    hop = false;
    hopAt = 0;
  }
  function tickOnce() {
    sim.tick(dt);
    const evs = sim.events();
    events.push(...evs);
    elapsed += dt;
    phaseTicks += 1;
  }
  /** 返回 true 表示通关/结束 */
  function step() {
    const s = sim.snapshot();
    // 小游戏：由策略接管，直到回到 playing
    if (s.phase === 'minigame') {
      playMinigame();
      tickOnce();
      return false;
    }
    if (s.phase === 'ending') {
      stopAll();
      tickOnce();
      return false;
    }
    if (s.phase === 'complete') {
      stopAll();
      tickOnce();
      return true;
    }
    if (s.phase === 'paused') {
      throw new Error('bot 意外进入 paused: ' + detail());
    }
    if (qi >= queue.length) {
      stopAll();
      tickOnce();
      return s.phase === 'complete';
    }
    const st = queue[qi];
    stopAll();
    switch (st.do) {
      case 'goto': {
        const p = s.players[st.slot];
        if (p.respawning) {
          if (elapsed > 5000) throw new Error('重生卡住: ' + detail());
          break;
        }
        const d = Math.hypot(p.x - st.x, p.z - st.z);
        if (d <= (st.tol ?? 0.18)) {
          finishStep();
          return false;
        }
        steer(st.slot, st.x, st.z, 0.1);
        if (d < best - 0.02) {
          best = d;
          noProg = 0;
        } else {
          noProg += dt;
        }
        // 卡住时小跳一下（仅用于小台阶；本关卡的主路线不需要靠它上高台）
        if (noProg > 1600 && p.onGround && !hop) {
          sim.input(st.slot, { type: 'jump' });
          hop = true;
          hopAt = elapsed;
        }
        if (hop && elapsed - hopAt > 140) {
          sim.input(st.slot, { type: 'jump-release' });
          hop = false;
          noProg = 0;
          best = d;
        }
        if (elapsed > 22000) throw new Error('goto 超时: ' + detail());
        break;
      }
      case 'jump': {
        if (elapsed === 0) sim.input(st.slot, { type: 'jump' });
        if (elapsed >= (st.holdMs ?? 160)) {
          sim.input(st.slot, { type: 'jump-release' });
          finishStep();
          return false;
        }
        break;
      }
      case 'wait': {
        if (elapsed >= st.ms) {
          finishStep();
          return false;
        }
        break;
      }
      case 'ability': {
        if (elapsed === 0) {
          const payload = { type: 'ability' };
          if (st.self === true) payload.self = true;
          sim.input(st.slot, payload);
        }
        finishStep();
        return false;
      }
      case 'cycle': {
        if (elapsed === 0) sim.input(st.slot, { type: 'cycle' });
        finishStep();
        return false;
      }
      case 'select': {
        if (s.selected === st.prop) {
          finishStep();
          return false;
        }
        if (!s.bag.includes(st.prop)) throw new Error(`物性袋 ${JSON.stringify(s.bag)} 没有 ${st.prop}: ` + detail());
        if (elapsed > 400) throw new Error(`切不到 ${st.prop}: ` + detail());
        sim.input(st.slot, { type: 'cycle' });
        break;
      }
      case 'interact': {
        if (elapsed === 0) sim.input(st.slot, { type: 'interact' });
        finishStep();
        return false;
      }
      default:
        throw new Error('未知步骤 ' + JSON.stringify(st));
    }
    tickOnce();
    return false;
  }
  return { step, events, get index() { return qi; }, get total() { return queue.length; } };
}

test('真实关卡自动通关：SOLUTION + 正常 input 从第一幕打到 complete，9/9 星屑、四灯、小游戏', () => {
  const sim = createSimulation({
    mode: 'local',
    players: [
      { slot: 0, name: '小取' },
      { slot: 1, name: '小予' },
    ],
  });
  const bot = createBot(sim, SOLUTION);
  const maxTicks = 30000;
  let ticks = 0;
  let done = false;
  try {
    for (; ticks < maxTicks; ticks += 1) {
      if (bot.step()) {
        done = true;
        break;
      }
    }
  } catch (err) {
    assert.fail(`bot 失败（tick ${ticks}）: ${err.message}`);
  }
  const s = sim.snapshot();
  assert.ok(done, `未在 ${maxTicks} tick 内通关；phase=${s.phase} act=${s.act} t=${s.t} step=${bot.index}/${bot.total}`);
  assert.equal(s.phase, 'complete');
  assert.equal(s.act, 2);
  assert.equal(s.stars, 9, '应收集全部 9 枚星屑');
  assert.deepEqual([...s.bag].sort(), ['bounce', 'float', 'magnet', 'slick'], '物性袋应集齐四性');
  const types = bot.events.map((e) => e.type);
  assert.ok(types.includes('minigame-start') && types.includes('minigame-end') && types.includes('minigame-resume'), '小游戏应完整跑完并回到主线');
  assert.ok(types.filter((t) => t === 'minigame-goal').length + (s.miniWinner === null ? 1 : 0) >= 1);
  assert.ok(s.receivers.filter((r) => r.kind === 'star').every((r) => r.active), '四盏星灯应全亮');
  for (const need of ['borrow', 'apply', 'act-change', 'minigame-start', 'minigame-end', 'minigame-resume', 'ending-start', 'complete']) {
    assert.ok(types.includes(need), `事件序列缺少 ${need}`);
  }
  assert.equal(types.filter((t) => t === 'act-change').length, 2);
  assert.equal(types.filter((t) => t === 'star').length, 9);
  assert.ok(types.filter((t) => t === 'checkpoint').length >= 6, '应经过多幕检查点');
  // 结算
  const result = sim.result();
  assert.ok(result);
  assert.equal(result.reason, 'chapter-complete');
  assert.equal(result.winner, null);
  assert.equal(result.stats.coop, true);
  assert.equal(result.stats.stars, 9);
  assert.equal(result.stats.title, '星光重聚');
  assert.ok(result.stats.timeMs > 30000, `通关用时 ${result.stats.timeMs}ms 应像真实游玩`);
  assert.ok(result.stats.notes.length >= 3);
  // complete 后幂等
  sim.tick(DT);
  sim.tick(DT);
  assert.equal(sim.snapshot().phase, 'complete');
  assert.equal(sim.result(), result);
  // 记录用时（测试日志，便于调关卡）
  console.log(`[adventure-levels] real playthrough complete: ticks=${ticks} simTime=${(s.t / 1000).toFixed(1)}s stars=${s.stars} bag=${s.bag.join('/')} miniWinner=${s.miniWinner}`);
});

/* ================================================================== *
 * 4.5 故事数据（story.js）与关卡/结算文案对齐
 * ================================================================== */
test('story.js：三幕故事与 ACTS 对齐；角色/对白/终章/结算/帮助文案齐全且短句可播', () => {
  assert.equal(CHAPTER.gameId, 'borrowed-wonders');
  assert.equal(CHAPTER.title, '万物皆可借');
  assert.equal(CHAPTER.chapterTitle, '借物镇的星光');
  assert.ok(CHAPTER.tagline && CHAPTER.summary);
  assert.equal(ACT_STORIES.length, ACTS.length);
  for (let i = 0; i < ACTS.length; i += 1) {
    const s = ACT_STORIES[i];
    assert.equal(s.id, ACTS[i].id);
    assert.equal(s.no, ACTS[i].no);
    assert.equal(s.title, ACTS[i].title);
    assert.equal(s.en, ACTS[i].en);
    assert.ok(s.card && s.subtitle);
    assert.ok(Array.isArray(s.intro) && s.intro.length >= 2);
    assert.ok(Array.isArray(s.outro) && s.outro.length >= 2);
    assert.ok(Array.isArray(s.tips) && s.tips.length >= 2);
    for (const line of [...s.intro, ...s.outro, ...(s.beats || [])]) {
      assert.ok(typeof line.text === 'string' && line.text.length > 0 && line.text.length <= 48, `对白过长/为空: ${line.text}`);
      if (line.speaker && line.speaker !== 'narrator') assert.ok(CHARACTERS[line.speaker], `未知说话人 ${line.speaker}`);
    }
  }
  assert.equal(getActStory(0).id, 'shop');
  assert.equal(getActStory('tower').id, 'tower');
  assert.equal(getCharacter('xiaoqu').slot, 0);
  assert.equal(getCharacter('xiaoyu').slot, 1);
  assert.equal(speakerName('xiaoqu'), '小取');
  assert.equal(speakerName('narrator'), '旁白');
  assert.equal(formatLine({ speaker: 'xiaoqu', text: '走！' }), '小取：走！');
  assert.equal(formatLine({ speaker: 'narrator', text: '夜色很深。' }), '夜色很深。');
  assert.ok(Array.isArray(PROLOGUE) && PROLOGUE.length >= 5);
  for (const line of PROLOGUE) {
    assert.ok(line.text.length > 0 && line.text.length <= 48);
    if (line.speaker !== 'narrator') assert.ok(CHARACTERS[line.speaker]);
  }
  // 小游戏 / 终章 / 结算文案与 sim 固定文案对齐
  assert.equal(MINIGAME_STORY.title, '星光弹弹球');
  assert.equal(MINIGAME_STORY.sticker, '弹弹王');
  assert.ok(MINIGAME_STORY.callouts.winP1.length && MINIGAME_STORY.callouts.winP2.length && MINIGAME_STORY.callouts.draw.length);
  assert.equal(ENDING_STORY.title, '把星光还给吸吸');
  assert.equal(ENDING_STORY.resultTitle, '星光重聚');
  assert.equal(ENDING_STORY.beats.length, 5);
  assert.ok(ENDING_STORY.beats.every((b, i, arr) => i === 0 || b.at > arr[i - 1].at), 'ending 节拍应按时间递增');
  assert.ok(ENDING_STORY.beats[ENDING_STORY.beats.length - 1].at < 3600, 'ending 节拍应在 3.6s 内');
  assert.equal(RESULT_STORY.complete.title, '星光重聚');
  assert.equal(RESULT_STORY.quit.title, '先回借物铺歇一会儿');
  assert.ok(RESULT_STORY.badges.length >= 4);
  assert.ok(RESULT_STORY.badges.some((b) => b.id === 'bounce-king' && /弹弹王/.test(b.title)));
  // BARKS / HELP
  for (const prop of ['float', 'bounce', 'slick', 'magnet']) {
    assert.ok(BARKS.borrow[prop].length >= 1);
    assert.ok(BARKS.apply[prop].length >= 1);
  }
  assert.ok(BARKS.star.length >= 1 && BARKS.checkpoint.length >= 1 && BARKS.fizzle.length >= 1);
  assert.ok(HELP.controls.length >= 3 && HELP.tips.length >= 3);
  // 终章灯 id 与 levels.js 对齐
  assert.deepEqual([...ENDING_STORY.xixiLamp].length > 0, true);
  assert.equal(ENDING_STORY.xixiLamp, '第五盏灯 · 吸吸');
});

/* ================================================================== *
 * 5. 重开本章 / 死亡重生不软锁（真实关卡 + sim）
 * ================================================================== */
test('真实关卡容错：第一幕掉入缺口自动回检查点；重开本章后仍可重新借源/开桥（不软锁）', () => {
  const sim = createSimulation({
    mode: 'local',
    players: [
      { slot: 0, name: '小取' },
      { slot: 1, name: '小予' },
    ],
  });
  // 让两人先落稳并触发起点检查点
  for (let i = 0; i < 90; i += 1) sim.tick(DT);
  sim.events();
  const s0 = sim.snapshot();
  assert.equal(s0.phase, 'playing');
  assert.equal(s0.checkpoint, 0);
  // P1 直接走向缺口（x 12..17）：不借浮力、不过桥 → 掉落 → 重生回起点检查点
  let respawnEvt = null;
  for (let i = 0; i < 900 && !respawnEvt; i += 1) {
    sim.input(0, { type: 'move', x: 1, z: 0 });
    sim.tick(DT);
    const ev = sim.events();
    respawnEvt = ev.find((e) => e.type === 'respawn') || null;
  }
  sim.input(0, { type: 'move', x: 0, z: 0 });
  assert.ok(respawnEvt, 'P1 应掉进缺口并触发重生');
  assert.equal(respawnEvt.slot, 0);
  const s1 = sim.snapshot();
  assert.ok(Math.abs(s1.players[0].x - 2.5) < 0.05 && Math.abs(s1.players[0].y) < 0.05, `重生应回到起点检查点：${s1.players[0].x},${s1.players[0].y}`);
  assert.equal(s1.bag.length, 0);
  // 暂停 → 重开本章：回出生点、物性袋清空、接收器重置
  sim.input(0, { type: 'pause-toggle' });
  sim.tick(DT);
  assert.equal(sim.snapshot().phase, 'paused');
  sim.input(1, { type: 'restart-act' });
  sim.tick(DT);
  const s2 = sim.snapshot();
  assert.equal(s2.phase, 'playing');
  assert.equal(s2.act, 0);
  assert.deepEqual(s2.bag, []);
  assert.equal(s2.selected, null);
  assert.ok(s2.receivers.every((r) => !r.active), '重开本章后接收器应重置');
  // 重开后仍能正常借浮力并开启云桥
  for (let i = 0; i < 40; i += 1) sim.tick(DT);
  sim.input(0, { type: 'move', x: 1, z: -1 }); // 走向气球
  for (let i = 0; i < 120; i += 1) {
    const p = sim.snapshot().players[0];
    const d = Math.hypot(p.x - 5.6, p.z + 1.8);
    sim.input(0, { type: 'move', x: (5.6 - p.x) / Math.max(0.3, d), z: (-1.8 - p.z) / Math.max(0.3, d) });
    sim.tick(DT);
    if (d < 0.3) break;
  }
  sim.input(0, { type: 'move', x: 0, z: 0 });
  sim.tick(DT);
  sim.input(0, { type: 'ability' });
  sim.tick(DT);
  assert.ok(sim.snapshot().bag.includes('float'), '重开后 P1 仍应能借到浮力');
});
