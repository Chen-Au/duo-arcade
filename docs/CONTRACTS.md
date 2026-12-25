# 双人电玩街 · 开发契约（CONTRACTS）

> 所有人先读这份契约，再读 `docs/DESIGN_BRIEF.md`。代码以本文件接口为准；有疑问先在群里说，不要默默改共享接口。
> 2026-12 扩展：机台从 4 款增加到 11 款，新增长线区（星屿奇旅、霓虹双侠、团子小窝）与短线区 4 款新机台；新增本地存档、`snapshotFor` 私密快照、合作结算。见文末「第 8 节」。
> 2026-12-25 Season 2「深水夜街」：机台从 11 款增加到 **14 款**（新增短线区 `night-kitchen` 深夜食堂、`starport-guard` 星港守卫、`neon-gambit` 霓虹棋局），11 款旧机台加入第二层机制；**插件/客户端/快照/结算/存档/私密快照契约不变**。新机制通过既有 `game:input` 发送（部分游戏用 `{type:'mode',mode:'s2'|'deep'}` 握手，真实客户端自动发送，旧测试默认 classic）；新增 3 首 BGM 与 7 个 SFX 预设。设计见 `docs/SEASON2_BRIEF.md`，验收见 `docs/QA_SEASON2.md`。

## 0. 项目一句话

`双人电玩街 / DUO ARCADE`：一个 Node 服务器 + 局域网房间码，两台设备（电脑或手机）各坐一方，**十四种**即开即玩的双人玩法（长线可存档 + 短线对决 + 双人合作/1V1）。零构建、零外网、开箱即跑。

- 技术栈：Node 24 + Express + Socket.IO；客户端原生 ES Modules + Canvas 2D + Web Audio。无 React、无打包。
- 启动：`npm start` → 默认从 `http://localhost:3888` 开始；若 3888 被占用会自动顺延（3889、3890…），以控制台/浏览器实际打开地址为准。同 Wi-Fi 设备访问 `http://<局域网IP>:<实际端口>`。
- 房间：2 人；房主选游戏；两人准备后房主开战；结算后可再来一局。
- 预卷：服务器发 `game:start` 后约 **3.2s** 才真正开始 tick，客户端在这段时间显示 VS 倒计时并预加载。渲染器在 `game:start` 时创建，必须能先画出静态/待机画面。

## 1. 目录与文件归属

| 归属 | 文件 |
|---|---|
| **lead** | `server/index.js`, `server/roomManager.js`, `server/saveStore.js`, `server/app.js`, `server/games/registry.js`, `public/index.html`, `public/js/app.js`, `public/js/game-meta.js`, `public/js/save-kit.js`, `public/css/arcade.css`, `public/css/zones.css`, `public/css/save-kit.css`, `tests/server*.test.js`, `tests/save-store.test.js`, `tests/platform-saves.test.js`, `README.md`, `start.bat`, `package.json` |
| **ui-dev** | `public/index.html`（可改造，保留约定 ID/脚本）, `public/css/arcade.css`, `public/js/ambient.js`, `public/art/**`（封面/插画/SVG）, `public/js/ui-*`（仅自己新建） |
| **audio-dev** | `public/js/audio.js`, `public/audio/**`（音乐/音效/语音；`public/audio/games/beat-duel/**` 由 beat-dev 负责）, `scripts/audio/**` |
| **rink-dev** | `server/games/neon-rink.js`, `public/js/games/neon-rink.js`, `public/css/games/neon-rink.css`（可选）, `tests/neon-rink.test.js`, 任何 `public/art/games/neon-rink/**` |
| **ink-dev** | `server/games/ink-rush.js`, `public/js/games/ink-rush.js`, `public/css/games/ink-rush.css`（可选）, `tests/ink-rush.test.js`, 任何 `public/art/games/ink-rush/**` |
| **beat-dev** | `server/games/beat-duel.js`, `public/js/games/beat-duel.js`, `public/css/games/beat-duel.css`（可选）, `public/audio/games/beat-duel/**`（歌曲 WAV + 谱面 JSON）, `scripts/beat-duel/**`, `tests/beat-duel.test.js` |
| **duel-dev** | `server/games/quick-draw.js`, `public/js/games/quick-draw.js`, `public/css/games/quick-draw.css`（可选）, `tests/quick-draw.test.js`, 任何 `public/art/games/quick-draw/**` |
| **star-isles-dev** | `server/games/star-isles.js`, `public/js/games/star-isles.js`, `public/css/games/star-isles.css`, `public/art/games/star-isles/**`, `public/art/covers/star-isles.svg`, `tests/star-isles.test.js` |
| **neon-duo-dev** | `server/games/neon-duo.js`, `public/js/games/neon-duo.js`, `public/css/games/neon-duo.css`, `public/art/covers/neon-duo.svg`, `tests/neon-duo.test.js` |
| **dumpling-home-dev** | `server/games/dumpling-home.js`, `public/js/games/dumpling-home.js`, `public/css/games/dumpling-home.css`, `public/art/covers/dumpling-home.svg`, `tests/dumpling-home.test.js` |
| **neon-drift-dev** | `server/games/neon-drift.js`, `public/js/games/neon-drift.js`, `public/css/games/neon-drift.css`, `public/art/covers/neon-drift.svg`, `tests/neon-drift.test.js` |
| **echo-grid-dev** | `server/games/echo-grid.js`, `public/js/games/echo-grid.js`, `public/css/games/echo-grid.css`, `public/art/covers/echo-grid.svg`, `tests/echo-grid.test.js` |
| **neon-range-dev** | `server/games/neon-range.js`, `public/js/games/neon-range.js`, `public/css/games/neon-range.css`, `public/art/covers/neon-range.svg`, `tests/neon-range.test.js` |
| **style-lab-dev** | `server/games/style-lab.js`, `public/js/games/style-lab.js`, `public/css/games/style-lab.css`, `public/art/covers/style-lab.svg`, `tests/style-lab.test.js` |

规则：
- **只改自己归属的文件**。需要别人文件改动时，发消息给 owner 或 lead；不要直接改。
- 游戏插件由 `server/games/registry.js` 自动发现：`server/games/<id>.js` 必须 default export 一个合法插件。
- 客户端渲染器由 app.js 动态 import：`public/js/games/<id>.js`，必须 default export `{ id, create(ctx) }`。
- 游戏可用自己的 CSS 文件（app.js 会在开局时自动插入 `<link>`）。也可在模块里内联 `<style>`（记得 destroy 时清掉）。
- 游戏内资源路径用绝对路径 `/art/...`、`/audio/...`，不要相对 import 二进制。

## 2. 游戏 ID 与主题色

| id | 中文名 | 英文 | 主题色（游戏各自的主色） |
|---|---|---|---|
| `neon-rink` | 霓虹冰球 | NEON RINK | 珊瑚粉 `#ff4d78` + 冰青 `#38f3ff` |
| `ink-rush` | 墨潮对决 | INK RUSH | 荧光绿 `#d7ff4f` + 紫 `#a78bfa` |
| `beat-duel` | 心跳节拍 | BEAT DUEL | 电紫 `#b07cff` + 桃红 `#ff5ca8` |
| `quick-draw` | 闪电拔枪 | QUICK DRAW | 琥珀 `#ffb547` + 朱红 `#ff5a3c` |
| `star-isles` | 星屿奇旅（长线） | STAR ISLES | 金光 `#ffcb6b` + 星紫 `#7c5cff` |
| `neon-duo` | 霓虹双侠（长线） | NEON DUO | 霓虹粉 `#ff6ad5` + 电青 `#53f0ff` |
| `dumpling-home` | 团子小窝（长线） | DUMPLING HOME | 蜜桃 `#ffb38a` + 薄荷 `#8fe3b0` |
| `neon-drift` | 霓虹漂移（短线） | NEON DRIFT | 橙 `#ff8a3d` + 青 `#40e6d0` |
| `echo-grid` | 回声灯阵（短线） | ECHO GRID | 薄荷 `#7cf7d4` + 紫 `#b388ff` |
| `neon-range` | 霓虹靶场（短线） | NEON RANGE | 红 `#ff6b6b` + 金 `#ffd84d` |
| `style-lab` | 霓虹衣橱（短线） | STYLE LAB | 桃粉 `#ff7eb6` + 紫 `#a78bfa` |
| `night-kitchen` | 深夜食堂（短线 · 合作） | NIGHT KITCHEN | 暖橙 `#ffb85c` + 火红 `#ff6a5c` |
| `starport-guard` | 星港守卫（短线 · 合作） | STARPORT GUARD | 星青 `#5ce1e6` + 暖金 `#ffcf66` |
| `neon-gambit` | 霓虹棋局（短线 · 1V1） | NEON GAMBIT | 金 `#f6c453` + 紫 `#b07cff` |

游戏元数据唯一来源：`public/js/game-meta.js`（含 `zone: 'long'|'short'`、`long`、`save`、`genre`、`cover`、`rules` 等）。Season 2 的 3 款新游戏沿用同一插件/渲染器契约；长线 3 款的新内容入口为 `game:input` 里的 `{type:'trial:enter', slot}`（星屿）与 `{type:'act2:enter', slot}`（双侠），存档字段加法式扩展。

全局玩家色（所有游戏统一）：P1 = `#ff5c8a`（珊瑚粉），P2 = `#3ee6ff`（电青）。玩家名显示用服务端给的 `players[slot].name`。玩家 0 = P1，玩家 1 = P2。

## 3. 服务器游戏插件契约

`server/games/<id>.js`：

```js
export default {
  id: 'neon-rink',        // 必须与文件名/游戏 id 一致
  title: '霓虹冰球',
  tickRate: 60,           // 建议 30 或 60；服务器每 tick 广播一次 snapshot
  create(ctx) {
    // ctx = {
    //   players: [{ slot: 0, name: '...' }, { slot: 1, name: '...' }],
    //   startAt: 1712345678901,      // epoch ms，真正开始 tick 的时间
    //   now: () => Date.now(),       // 服务器时钟函数（测试可注入假时钟）
    //   rng: () => number,           // 0..1 可复现随机数
    // }
    return {
      input(slot, payload) {},      // 客户端 game:input 透传；slot 为 0/1。payload 任意 JSON；注意校验
      tick(dtMs) {},                // 固定步长 dtMs = 1000 / tickRate；不要依赖 wall clock 做核心计时
      snapshot() { return {}; },    // 必须是 JSON 可序列化对象，每 tick 发一次；控制体积
      events() { return []; },      // 可选：返回本 tick 产生的事件数组；每个元素至少 { type: string, ... }，发完即清空
      result() { return null; },    // 可选：返回 null 表示未结束；返回 { winner: 0|1|null, reason: '...', stats?: {...} } 表示结束
    };
  },
};
```

要点：
- **权威逻辑在服务器**。客户端只负责输入、表现。不要相信客户端发来的分数/位置（节拍游戏允许客户端报判定，见其专属说明）。
- 一场游戏在 `create` 后，服务器会等到 `startAt` 才开始循环调用 `tick`。所以 `tick` 的累计时间 0 即 `startAt`。
- 定时/倒计时全部用累计 `elapsedMs`，不要用 `setTimeout` 或 `Date.now()`（`now()` 仅用于「拔枪」这种需要比较真实输入到达时刻的场景）。
- `snapshot` 每 tick 都会广播给 2 个客户端。尽量 < 20KB；墨潮的地图请压缩（base64/RLE）。若 `tickRate` 高（60），要控制字段量。
- 事件用于音效/特效/大字提示，如 `{type:'goal', by:0}`、`{type:'round-go'}`。客户端 `onEvent(evt)` 收到。
- 结束：`tick` 后 `result()` 返回结果；服务器广播最终 snapshot、事件、`game:over`，房间进入 `over`。之后不再 tick。
  - `result` 的 `stats` **请统一用这个格式**，App 结算层会直接渲染：
    ```js
    {
      winner: 0 | 1 | null,
      reason: 'finished',
      stats: {
        summary: '7 : 3',                       // 可选，主比分/主数据，展示在副标题
        rows: [                                 // 可选，双方数据对比表
          { label: '进球', p1: '7', p2: '3' },
          { label: '最快反应', p1: '214ms', p2: '236ms' },
        ],
      },
    }
    ```
    没有 `rows` 时 App 会退化显示 `summary` 或空；不遵循格式也不会崩，但请尽量遵守，结算会更漂亮。
- 断线：服务器会中止当前游戏并回到大厅等待重连；插件无需处理断线。
- 测试：在 `tests/<id>.test.js` 用 node:test 直接 import 你的插件，构造两个玩家和可注入的 `rng/now`，覆盖核心规则 + 结束条件。测试不应依赖真实计时器。
- 每个输入都必须做范围/类型校验，避免坏数据把服务器搞崩。收到未知输入忽略即可。

服务器额外发给客户端的数据：
- `game:start`: `{ gameId, startAt, serverNow, players: [{slot, name}] }`（在 `startAt` 前约 3.2s 发出）
- `game:state`: 你的 `snapshot()` + `{ serverNow }`
- `game:event`: 你的每个事件 + `{ type, ... }`
- `game:over`: `{ gameId, winner, reason, stats, players, serverNow }`
- `game:aborted`: `{ gameId, reason }`

## 4. 客户端渲染器契约

`public/js/games/<id>.js`：

```js
import { audio } from '../audio.js';

export default {
  id: 'neon-rink',
  async create(ctx) {
    // ctx = {
    //   stage: HTMLElement,        // 舞台容器（已扣除顶部游戏栏）。你拥有它内部的一切 DOM；不要动 stage 外部
    //   startAt: number,           // 服务器 epoch ms，游戏真正开始时间（同时是音频/谱面的 t=0）
    //   players: [{slot, name}],   // 2 位玩家
    //   mySlot: 0 | 1,             // 本设备玩家
    //   audio,                     // 共享音频引擎（见第 5 节）
    //   net: {
    //     sendInput(payload),      // 发送 game:input；payload 会被服务器转给插件的 input(mySlot, payload)
    //     serverNow(),             // 已校时的服务器 epoch ms（用于节拍音画同步、拔枪显示等）
    //   },
    // }
    //
    // 在这里构建 DOM/Canvas、绑定输入、加载资源、开始自己的 rAF 循环。
    // 注意：游戏 stage 在预卷结束后才显示；此函数在 game:start 时就调用，有 ~3.2s 预加载时间。
    // 如果模块顶层就发起资源 fetch/decode，可让 App 在选游戏时预取模块，加载更快。
    return {
      onState(snapshot) {},      // 每 tick 调用；snapshot 已含 serverNow
      onEvent(evt) {},           // 服务器事件
      onOver(result) {},         // 游戏结束瞬间调用；可播放胜利/失败动画（随后 App 会弹结算层）
      destroy() {},              // 必须清理：rAF、事件监听、ResizeObserver、DOM、定时器等
    };
  },
};
```

要点：
- 只操作 `ctx.stage` 内的 DOM。`stage` 是全屏舞台（顶部栏之下），用 CSS `position:relative; overflow:hidden`，内部自行做响应式（建议用 ResizeObserver 或 `window.resize`）。
- 视觉规格：
  - 桌面优先，但**手机竖屏必须能玩**（触控操作、字号可读，各机台都应支持；墨潮/冰球/漂移/双侠可提示「横屏更爽」，但不能不能玩）。
  - 动画用 `requestAnimationFrame`；状态用服务器快照做渲染 + 轻量本地插值/外推/拖尾，不要用客户端物理替代服务器结果。
  - 页面隐藏/`destroy` 时暂停或清理 rAF 和 Audio 节点。
  - 首帧不能是空白；等 `onState` 时也先画一个好看的待机/预卷态（App 的预卷层会盖住前 3.2s，但随后第一帧应当有内容）。
- 输入：`ctx.net.sendInput({...})`。移动类输入建议 ~30-60Hz 节流；按键事件即时发。不要发超大对象。
- 音效通过 `audio.sfx(name, opts)`；背景音乐用 `audio.startMusic(track)`（节拍游戏除外，见专属说明）。App 在大厅/首页会播放 `hub` 音乐。不要自己创建全局音频开关。
- 结算/离开按钮由 App 提供（游戏顶栏 + 结算层），渲染器不要重复做「退出」按钮；可在游戏内做「规则说明」轻量浮层。
- 客户端也要有基本防护：如果 snapshot 缺字段/对手数据未到，不抛异常。

### 4.1 预卷与结算（App 负责）

- `game:start` → App 显示全屏 VS 倒计时层（约 3.2s，含 3-2-1），同时创建渲染器（`#stage` 仍保持正常布局、不被 `display:none`，预卷层用绝对定位盖住它，这样渲染器能正确量尺寸）；到 `startAt` 时隐藏预卷，服务器开始发 `game:state`。
- `game:over` → 调用渲染器 `onOver(result)`；约 **1.4s** 后 App 在舞台上方弹出结算层（玩家色、胜者、比分/数据、彩带），游戏画面继续在下方播放。**App 负责播放结算音 `ui-victory` / `ui-defeat`并放彩带**；渲染器的 `onOver` 请专注舞台内高光动画，可再放自己的小音效，但不要重复播放胜负主音，避免叠音。
- 结算层按钮：`再来一局`（双方都点后自动重开，显示等待对手）、`回到大厅`（双方回大厅，重置准备状态）。具体 DOM/事件由 App 处理。
- 因此渲染器在 `onOver` 里应播放自己的高光结尾动画，不必自己画全覆盖的结算菜单，但可以画舞台内的「WIN」氛围。

## 5. 共享音频 API（audio-dev 交付，游戏直接用）

`import { audio } from '../audio.js';`

```js
audio.unlock()                 // 首次用户手势时 App 会调用；也可自己调用。幂等
audio.sfx(name, opts?)         // opts: { gain?: 1, rate?: 1, pan?: -1..1, delay?: 秒 }
audio.startMusic(track, opts?) // track: 'hub' | 'rink' | 'ink' | 'duel'；交叉淡入；重复调用同曲不重启
audio.stopMusic(opts?)         // { fadeMs?: 400 }
audio.ctx                     // AudioContext（已解锁时）；节拍游戏可用它解码 WAV 并精确调度
audio.isMuted() / audio.setMuted(bool) / audio.toggleMuted()
```

- 所有方法在未解锁/静音时应安全 no-op；`audio.ctx` 在未解锁时可能为 `null`。
- 音量：SFX 相对 master 适中，单次调用的 `gain` 默认 1；大量粒子/连击可叠多个但注意响度。
- 预设名（**audio-dev 必须实现全部**，未知名字安全忽略）：

| 分类 | 名称 |
|---|---|
| UI | `ui-click`, `ui-hover`, `ui-open`, `ui-close`, `ui-error`, `ui-copy`, `ui-ready`, `ui-unready`, `ui-join`, `ui-countdown`, `ui-go`, `ui-victory`, `ui-defeat`, `ui-tick` |
| 通用 | `hit`, `bounce`, `goal`, `powerup`, `spawn`, `shoot`, `splat`, `dash`, `explode`, `whoosh`, `combo`, `fail`, `tick`, `heartbeat`, `alarm`, `perfect`, `great`, `good`, `miss`, `gunshot`, `ricochet`, `feint` |

- 背景音乐：`hub`（大厅，梦幻 synthwave）、`rink`（冰球，高速电子）、`ink`（墨潮，放克/碎拍）、`duel`（拔枪，西部电子/紧张）。可循环，交叉淡化。
- 节拍游戏自己生成并播放主曲（见其 brief）；进入该游戏时调用 `audio.stopMusic()` 停掉共享 BGM；结束时停自己的歌。其余游戏进入时调用 `audio.startMusic('rink'/'ink'/'duel')`。
- 所有音频资产必须本地化在 `public/audio/`，不依赖外网、不依赖用户点击外部资源。允许程序化合成（Web Audio）与/或预生成 WAV/MP3。总大小尽量 < 12MB。

## 6. 联机流程与事件（App 负责）

服务器 Socket.IO 事件（客户端一般只需用 app 提供的按钮，不用直接发；了解有好处）：

- C→S：`room:create {name}`, `room:join {code, name}`, `room:resume {code, token}`, `room:leave`, `room:select {gameId}`, `room:ready {ready}`, `room:start`, `room:rematch`, `room:toLobby`, `game:input {type,...}`, `clock:sync {t0}`
- S→C：`room:update`、`game:start`、`game:state`、`game:event`、`game:over`、`game:aborted`、`room:notice`、`clock:sync` ack
- 房间码 4 位大写（无 0/O/1/I 等易混字符），创建后可复制邀请链接/二维码。
- 断线：座位保留 10 秒等待重连；进行中的游戏会被中止回到大厅；主动点「离开」立即让出座位。
- 当前页面会话存在 `sessionStorage`，刷新可自动回房；邀请链接 `?room=CODE` 会预填房间码。

## 7. 运行与自测

- 启动：`npm start`（默认从 3888 起，被占用自动顺延；`PORT` 只决定起始端口）。`npm test` 跑 `tests/` 下全部 `*.test.js`。
- 自测联机：同一台电脑开两个浏览器标签页（一个建房间，一个输房间码加入）或两个浏览器窗口；最好用 Chrome/Edge。Playwright 用系统 Edge：`C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe`。
- 每个游戏至少要能在两个标签页中完成一局（可先用 30-60 秒短局验证），并有无 console error。
- 不要提交 `node_modules`；不要修改 `旧版_红中飞飞飞/` 里的任何内容（已归档）。
- 完成时，在交付消息里写：改动了哪些文件、如何验证、已知问题/未完成项。最后一行按要求写收尾。

## 8. 长线扩展契约（2026-12）

### 8.1 本地存档仓库 `server/saveStore.js`

```js
const store = createSaveStore({ file: 'server/data_local/saves.json' }); // file:null = 纯内存
// roomManager 注入的 ctx.store 已绑定 gameId、pairKey 与双方身份：
const scoped = store.scope(gameId, pairKey, {
  players: [{ slot: 0, name: '阿电', profileId: 'duo_…' }, { slot: 1, name: '小霓', profileId: 'duo_…' }],
});
scoped.list();                 // [{ slot, updatedAt, meta }]
scoped.get(slot);              // { slot, data, meta, updatedAt } | null
scoped.set(slot, data, meta);  // { ok:true, updatedAt } | { ok:false, error }
scoped.delete(slot);           // { ok:true, removed }
```

- 每对玩家每个游戏 3 个槽位（槽位 1–3）；单槽 data ≤ 64KB。
- `scope` 第 3 个参数可选；传入 `players` 后，每次写盘都会把双方昵称与玩家 ID 写入 `pairs[pairKey].players = [{ slot, name, id }]`（id 为持久 profileId；不存 token/socketId）。改昵称后只更新 name，ID 不变；无 profileId 时 id 为空字符串。旧存档没有 `players` 字段仍可读取，下次写盘补上。
- 默认写 `server/data_local/saves.json`；`DUO_SAVE_FILE` 可覆盖；测试请用临时文件或 `createMemorySaveStore()`。
- pairKey 由两台设备各自的 `localStorage` 持久 profileId 排序哈希得到；客户端在 `room:create` / `room:join` 的 payload 里带 `profileId`。昵称变了也能续档；换浏览器/清站点数据会匹配不到旧档。没有 profileId 的旧客户端退回用双方昵称匹配。
- 服务端插件在 `create(ctx)` 里拿 `ctx.store`；`ctx.store` 可能不存在（纯单测），需要优雅降级。

### 8.2 长线游戏流程与存档菜单

长线游戏在 client 中复用 `public/js/save-kit.js` 的 `createSaveMenu`：

```js
const menu = createSaveMenu({ stage, net: ctx.net, title, en, tagline, accent, accent2, tips });
// onState(snapshot) 里：menu.update(snapshot.save)
// destroy() 时：menu.destroy()
```

每帧 snapshot 必须带：

```js
save: {
  status: 'menu' | 'playing',
  activeSlot: 1 | 2 | 3 | null,
  savedAt: number | null,
  slots: [{ slot, empty, title, subtitle, detail, updatedAt }],
  // 以下由 roomManager 自动注入（游戏插件不用自己拼）：
  identity: { players: [{ slot, name, id }] }, // id = 该玩家持久 profileId
}
```

- `identity` 由 `roomManager.withSaveIdentity()` 在发 `game:state` 前注入：只要 snapshot 有 `save` 对象，就会带上当前房间两位玩家的昵称与 ID。`save-kit` 会自动在菜单顶部显示「这对存档的主人」、完整 ID、以及「复制双人 ID」按钮。
- 如果游戏渲染器会自己归一化/重写 `snapshot.save` 再交给 `save-kit`，必须保留 `identity` 字段（例如星屿奇旅的 `normalizeSave` 已保留），否则菜单不会显示存档主人。
- 该信息只是展示/存档用途，不参与鉴权；存档匹配仍只用 pairKey。

- `status:'menu'` 时显示三个存档位；菜单会发送 `{type:'save:load'|'save:new'|'save:delete', slot}`。
- 服务端在 `menu` 状态处理这三种输入；`save:new` 新建并写盘、`save:load` 读档、`save:delete` 删除后仍留在菜单。其它输入在菜单态一律忽略。
- `status:'playing'` 时菜单隐藏，只留右上角「已自动存档」小标签；关键动作 / 每 15–30 秒检查点 / 章节结束自动 `ctx.store.set`。
- 结算后若要「继续旅程」，由 App 的「继续旅程 / 再来一局」重开新实例，新实例重新进入存档菜单；不做自动续关。
- 长线游戏的周结算等中间结算可自包含在舞台内（不调用 `result()`），但必须写盘并更新 `save.slots`。

### 8.3 私密快照 `snapshotFor(slot)`

需要隐藏信息的游戏（回声灯阵线索、霓虹衣橱准备阶段）实现：

```js
snapshot()           // 公共快照；不能含任何私密信息
snapshotFor(slot)    // 返回该玩家完整快照（含 private 字段）；0/1 可不同
```

- 房间 tick 检测到 `snapshotFor` 后，改为分别向两位玩家的 socket 发送各自的 `game:state`；公共 `snapshot()` 仅在异常回退时使用。
- 公共 `game:event` 仍会广播给双方，私密线索/当前选择不要放进事件。私密信息只在各自 `snapshotFor` 里。
- `snapshotFor` 抛错时服务器会用公共快照兜底，不会因此中止游戏；但公快照不应泄露答案。

### 8.4 合作结算

非对抗关卡/解谜/长线章节完成时返回：

```js
{
  winner: null,
  reason: 'chapter-clear',
  stats: {
    coop: true,
    title: '第 2 章 · ...',   // 结算大标题
    summary: '主要数据/说明',  // 结算正文
    notes: ['数据 1', '数据 2'], // 0–8 条 chip；不要放长段文本
    failed?: false,           // true = 失败/超时，App 用失败配色
  },
}
```

- App 会对 `stats.coop` 显示合作结算样式，不显示 P1:P2 对比；`stats.notes` 会渲染成标签。
- 长线游戏全部使用合作结算；短线游戏中 `echo-grid` 也使用合作结算。
- `winner` 必须为 `null`；`stats.title`、`summary`、`notes` 建议提供。

### 8.5 首页 / 大厅分区

- 所有机台来自 `public/js/game-meta.js` 的 `GAMES`；首页与大厅由 `app.js` 动态渲染，不再在 `index.html` 写死卡片。
- `game.zone: 'long' | 'short'`；`long:true/save:true` 的游戏进入「长线区」，卡片显示「本地存档」角标。
- 大厅支持「全部机台 / 长线区 / 短线区」筛选。
- 新增机台请改 `GAMES` 与卡片文案，不要改 `index.html` 的静态卡片；规则弹窗自动读取 `rules / controlDesktop / controlMobile`。
