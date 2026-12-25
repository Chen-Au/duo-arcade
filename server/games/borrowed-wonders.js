// 《万物皆可借》BORROWED WONDERS — 权威服务端插件（LAN 双人）
// 复用浏览器本地同屏的同一份 shared/sim.js；房间循环以 60Hz 固定步长驱动。
// 插件只暴露 roomManager 约定的 input/tick/snapshot/events/result；不做持久化存档。
import { createSimulation } from '../../public/adventure/shared/sim.js';

const DEFAULT_PLAYERS = [
  { slot: 0, name: '小取' },
  { slot: 1, name: '小予' },
];

function sanitizePlayers(players) {
  if (!Array.isArray(players)) return DEFAULT_PLAYERS.map((p) => ({ ...p }));
  return [0, 1].map((slot) => {
    const found = players.find((p) => p && Number(p.slot) === slot);
    const name = typeof found?.name === 'string' && found.name.trim() ? found.name.trim().slice(0, 16) : DEFAULT_PLAYERS[slot].name;
    return { slot, name };
  });
}

export default {
  id: 'borrowed-wonders',
  title: '万物皆可借',
  tickRate: 60,

  create(ctx = {}) {
    const sim = createSimulation({
      mode: 'lan',
      players: sanitizePlayers(ctx.players),
    });

    return {
      input(slot, payload) {
        // 模拟本身对坏输入是安全的；这里再兜一层，绝不让异常冒到房间循环
        try {
          sim.input(slot, payload);
        } catch {
          /* ignore malformed input */
        }
      },
      tick(dt) {
        sim.tick(dt);
      },
      snapshot() {
        return sim.snapshot();
      },
      events() {
        return sim.events();
      },
      result() {
        return sim.result();
      },
    };
  },
};
