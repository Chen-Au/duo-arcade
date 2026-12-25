# 《万物皆可借》QA 工具与 E2E

本目录归 QA 所有，只读游戏代码；测试服务器使用随机端口（`startServer({ port: 0 })`），不占 3888/3889/3947，不写正式存档（`saveFile: null`）。

## 目录

| 文件 | 用途 |
|---|---|
| `virtual-gamepad.mjs` | **虚拟手柄**：`addInitScript` 覆盖 `navigator.getGamepads`，2 个 standard 手柄、按钮边缘、模拟量、震动调用记录、热插拔事件；Node 侧驱动封装。 |
| `browser.mjs` | 测试底座：系统 Edge headless（WebGL2 = ANGLE SwiftShader）、临时服务器、页面诊断（console error/pageerror/HTTP≥400/网络失败）、截图、PASS/FAIL 汇总。 |
| `selftest-gamepad.mjs` | 虚拟手柄 + WebGL2 自检（不依赖游戏页面）。 |
| `protocol-probe.mjs` | 房间协议探针（socket.io-client）：建房/加入/选机台/准备/出发/game:state/输入/暂停/重开/退出/回大厅；同时检查 `/api/info`、`/api/qr`、`/adventure/`。 |
| `e2e-pure-gamepad.mjs` | 纯手柄本地同屏：标题 → 本地同屏 → 开始 → 移动/跳跃/借/予/第一谜题 → 暂停/继续/重开 → 结束/返回；1440×900、1920×1080、分屏截图。 |
| `e2e-lan.mjs` | 局域网双人：两个浏览器上下文（桌面 + 手机）建房/扫码或暗号加入 → 自动准备 → 出发 → 3-2-1 → 独立视角/同步/独立移动 → 暂停/恢复 → 撤退回大厅。 |
| `e2e-flow.mjs` | 完整流程：三幕 + 小游戏 + 终章 + 结算（合法输入 / `?test=1` bot）；含失败复活、重开恢复、小游戏平局/超时、一操作一挂机表现、手柄/画面/音频/HUD/移动端检查。 |
| `run-all.mjs` | 串行跑全部（各脚本独立起停服务器，互不干扰）。 |

## 虚拟手柄用法

```js
import { launchEdge, openContext, openPage } from './browser.mjs';
import { installVirtualGamepads, BUTTON } from './virtual-gamepad.mjs';

const browser = await launchEdge();
const context = await openContext(browser, { width: 1440, height: 900 });

// 方式 A：通过 openPage（推荐）——安装手柄 + 诊断 + goto
const { page, diag, pads } = await openPage(context, { url: `${BASE}/adventure/`, gamepads: 2, label: 'desktop' });

// 方式 B：自己管（必须在 goto 之前 addInitScript）
const page2 = await context.newPage();
const pads2 = await installVirtualGamepads(page2, { count: 1 });
await page2.goto(url);

// 菜单：左摇杆/D-pad 移动焦点，✕ 确认，○ 返回
await pads.setStick(0, 0, 1);        // 左摇杆向下
await pads.wait(120);
await pads.reset(0);
await pads.tap(0, BUTTON.CROSS);     // ✕（press 90ms + release + settle）

// 游戏：P1 用手柄 0，P2 用手柄 1
await pads.holdStick(0, { lx: 1, ly: 0 }, 800);  // 向 +X 走 0.8s
await pads.tap(0, BUTTON.CROSS, 160);            // 跳（按住更久 = 跳更高）
await pads.tap(0, BUTTON.SQUARE);                // □ 借
await pads.chord(1, [BUTTON.L1, BUTTON.SQUARE]); // P2: L1+□ 强制给自己
await pads.tap(1, BUTTON.TRIANGLE);              // △ 切换物性
await pads.tap(0, BUTTON.CIRCLE);                // ○ 互动/推门
await pads.tap(0, BUTTON.OPTIONS);               // Options 暂停

console.log(await pads.getVibration(0)); // 震动调用记录：[{index,type,strongMagnitude,weakMagnitude,duration,at}]
console.log(await pads.getState());      // 页面内状态快照（含按钮/摇杆/输入日志）

console.log(diag.summary());             // desktop: console=0 pageerror=0 http=0 netfail=0
await browser.close();
```

### 按钮索引（standard mapping）

`0 ✕/Cross`、`1 ○/Circle`、`2 □/Square`、`3 △/Triangle`、`4 L1`、`5 R1`、`6 L2`、`7 R2`、`8 Share`、`9 Options`、`10 L3`、`11 R3`、`12 ↑`、`13 ↓`、`14 ←`、`15 →`、`16 PS`、`17 Touchpad`（简报 §5 的扩展位，虚拟手柄提供 18 个按钮以兼容）。

### 行为约定

- `getGamepads()` 永远返回长度 4 的数组；连接的手柄在对应 index 上，未连接为 `null`。支持 0–4 个虚拟手柄（`count`）。
- 按钮 `pressed` 在 Node 侧 `press()` 时立即为 `true`、`value=1`；模拟量用 `setTrigger(slot, 6|7, value)`（value > 0.5 才 `pressed`，与 Chromium 对扳机的处理一致）。
- 轴写入会钳制在 `[-1, 1]`；对象形式 `{lx, ly, rx, ry}` 或数组 `[lx,ly,rx,ry]`。
- 震动：`vibrationActuator.playEffect(type, params)` 会安全 resolve("complete") 并记录；`rejectVibration:true` 可模拟失败（Promise reject）；`playEffect` 始终存在，便于验证「不支持时安全 no-op」之外的真实调用。
- 事件：初始化时在 `DOMContentLoaded` 派发一次 `gamepadconnected`（每手柄一次）；`connect()/disconnect()` 会派发对应事件。若页面在更晚时机才创建输入管理器，请轮询 `getGamepads()`，或在页面内调用 `__QA_GAMEPADS__.emitConnected()` 手动补发。
- 页面内手动驱动（不经过 Node）：`window.__QA_GAMEPADS__`，含 `press/release/setStick/setAxes/setTrigger/reset/connect/disconnect/getState/getVibration/clearVibration/emitConnected`。
- 已知限制：虚拟手柄 `mapping:'standard'`、`id` 为 DualSense/DualShock 4 字符串，但**不是真实蓝牙/USB 手柄**；电机的物理震感、浏览器真实轮询时序、厂商驱动行为未覆盖。真机实测另行记录。

## 运行

```powershell
# 自检（虚拟手柄 + WebGL2）
node scripts/adventure/selftest-gamepad.mjs
# 房间协议 + 静态入口 + 插件注册探针
node scripts/adventure/protocol-probe.mjs
# 浏览器 E2E（按脚本）
node scripts/adventure/e2e-pure-gamepad.mjs
node scripts/adventure/e2e-lan.mjs
node scripts/adventure/e2e-flow.mjs
# 全部
node scripts/adventure/run-all.mjs
```

产物：`screenshots/adventure/*.png`（验收截图）、`test-results/adventure/*.json`（检查明细/摘要）。临时/中间产物放 `test-results/adventure/`。
