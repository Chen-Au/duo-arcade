# 前端 DOM 契约（ui-dev ↔ app.js）

> index.html 由 ui-dev 主导，app.js 只依赖下面这些钩子。**保留 id / data-action / 必要结构**，其余视觉与结构自由发挥。任何钩子增减先消息 lead。
> 所有可点击控件请用真实 `<button type="button">`（或表单 submit），app.js 统一事件委托。
> 隐藏一律用 `[hidden]`；CSS 请保证 `[hidden]{display:none!important}`。

## 全局

- `body[data-screen="home|lobby|game"]`、`#app[data-screen]`：app.js 会设置。
- `<canvas id="ambient-canvas">` 固定全屏背景（ui-dev 的 ambient.js 负责）。
- `<button id="mute-toggle" data-action="toggle-mute">`：全局静音开关（固定/悬浮位置由 ui 定），app.js 绑定、切换 `.is-muted`、`aria-pressed`。
- `#toast`：toast 容器，app.js 往里 append `<div class="toast">`（可能有 `.toast--error`、`.toast--good`），约 3s 自动移除。
- `#modal`（默认 hidden）：通用弹窗遮罩；内部 `#modal-card`，含 `#modal-title`、`#modal-body`、`[data-action="close-modal"]`（可多个）、`#modal-close`。app.js 负责 hidden 切换、内容填充。
- `#confetti`（可选，默认空容器）：结算彩带容器；app.js 会向 `#result-layer` 或 `#confetti` 注入 `.confetti-piece`（内联 CSS 变量 `--c`、`--x`、`--d`、`--r` 等）。请给 `.confetti-piece` 基础样式/动画；如不想做，告诉 lead，app.js 自己处理。
- 连接状态/错误：app.js 用 toast 即可，不需要专门节点。

## 首页 `#screen-home`

- 名字输入：`<input id="player-name" maxlength="12" autocomplete="nickname">`，在创建/加入时共用。App 会读写它并记住上次昵称。
- 创建：`<button data-action="create-room">包场开玩</button>`（任意位置，1 个）。
- 加入表单：`<form id="join-form">`，内含 `<input id="join-code" maxlength="4" inputmode="text" autocomplete="off">` 和 submit 按钮 `<button data-action="join-room">`（type=submit 即可，app.js 监听 form submit 并阻止默认）。`?room=CODE` 邀请链接会由 app.js 自动填入 #join-code 并聚焦。
- 四张游戏机台卡：`<button type="button" class="game-card" data-game-id="neon-rink">`（id 分别为 `neon-rink` / `ink-rush` / `beat-duel` / `quick-draw`）。内容可静态写死，文案/封面参考 `public/js/game-meta.js` 和 `/art/covers/*.svg`。点击卡片 app.js 会打开规则预览 modal。游戏名/文案请与 game-meta 一致（如要改先告诉 lead）。
- 首页其余静态内容（hero、跑马灯、页脚）自由发挥。App 不会重绘它们。

## 大厅 `#screen-lobby`

- 房间码：`#room-code`（textContent 由 app 填 4 位大写）。
- 邀请：
  - `#invite-url`（app 填可复制的邀请链接，如 `http://192.168.x.x:3888/?room=ABCD`；端口以实际启动为准）。
  - `[data-action="copy-invite"]` 复制邀请链接；`[data-action="copy-code"]` 复制房间码。
  - `[data-action="toggle-qr"]` 打开/关闭二维码面板；`#qr-panel`（默认 hidden）；`#qr-image`（img，app 填 `/api/qr?text=...`）；`#lan-url`（app 填局域网地址说明）。
  - `#copy-hint`（可选，app 可写“已复制”等）。
- 座位：`#seat-0`、`#seat-1` 始终存在；app 会在内部填充：
  - `[data-seat-name]`（textContent 写玩家名或“等待加入”）
  - `[data-seat-status]`（textContent 写状态，如“房主 · 已准备 / 等待对手 / 掉线重连中…”）
  - `[data-seat-avatar]`（textContent 写玩家名首字）
  - app 切换 class：`is-empty`、`is-you`、`is-host`、`is-offline`、`is-ready`。请给这些状态做明显视觉。
- 机台选择：`#lobby-games` 内放四个 `<button type="button" data-action="select-game" data-game-id="...">`；选中时 app 加 `.is-selected`；非房主点击会被忽略（也可保持可点但弹提示）。可同时显示小封面/名字/标签。
- 操作：
  - `#ready-btn[data-action="ready"]`（app 改 textContent 为“准备 / 取消准备”，并切 `.is-ready`、disabled、aria-pressed）。
  - `#start-btn[data-action="start"]`（app 控制 disabled；只在房主且双方 ready 时可用）。
  - `#leave-btn[data-action="leave-room"]`（离开房间 → 回首页）。
- 状态提示：`#lobby-hint`（app 写一行提示：选机台/等对手/双方准备后开战/等待对手重连…）。
- 可选：`#lobby-game-name`（app 写当前机台名）、`#lobby-game-tagline`。没有也不影响。
- 其余房间氛围自由发挥。

## 游戏 `#screen-game`

- `#game-bar`：顶栏（高度建议 64px 桌面 / 52px 手机，stage 会占剩余高度）。
  - `#game-bar-title`：app 写入 `霓虹冰球` 等。
  - `#game-code`：app 写房间码。
  - `[data-action="show-rules"]`：打开当前游戏规则 modal。
  - `#leave-game-btn[data-action="leave-room"]`：离开房间。
  - 不需要在顶栏放比分/玩家名（游戏 HUD 自己负责），但可放装饰。
- `#stage`：游戏渲染器独占的全屏舞台容器；`flex:1; min-height:0; position:relative; overflow:hidden`。**不要**在 index.html 里往 #stage 里放静态内容（app.js 会在每局清空）。
- `#prelude`（默认 hidden）：预卷/VS 层，覆盖游戏区域（或全屏，建议在 #screen-game 内绝对定位盖住 #stage 和 #game-bar；注意 #leave 不一定要能点）。app 会填：
  - `#prelude-game`（游戏名）、`#prelude-en`（英文名）
  - `#prelude-p1`、`#prelude-p2`（玩家名）
  - `#prelude-count`（`3` → `2` → `1` → `GO!`；app 每次改 text 并加/移除 `.is-pulse` 重触发动画）
  - 预卷层显示期间 stage 仍为 hidden（`#screen-game.is-preroll` 可钩）；到 startAt 时 app 隐藏 #prelude、显示 stage。
- `#result-layer`（默认 hidden）：结算层，覆盖舞台。app 会填：
  - `#result-kicker`（如 `PLAYER 1 WINS` / `DRAW`）
  - `#result-title`（如 `玩家一号 获胜` / `平局`）
  - `#result-sub`（一句话/比分，如 `7 : 3` 或 `霓虹冰球 · 90 秒`）
  - `#result-stats`（app 填 HTML，使用 `.result-stats` / `.stat-row` 等你自己定的类；可先用简单结构，允许 app 用 `<div class="result-stats">...`；如你有更具体结构，请消息 lead）
  - `#result-rematch[data-action="rematch"]`（再来一局；app 改文案/disabled 显示等待对手）
  - `#result-lobby[data-action="to-lobby"]`（回大厅）
  - `#result-hint`（app 写“等待对手也点再来一局…”等）
  - `#result-layer` 显示时 body 仍为 game。游戏画面可继续做背景动画。
- 游戏内渲染器只操作 `#stage` 内部。`#game-bar` / `#prelude` / `#result-layer` 由 app 管。规则 modal 由 app 管。

## 注意事项

- 不要给 `#app`、`#screen-home` 等写 `display` 覆盖逻辑；`#screen-home/#screen-lobby/#screen-game` 的显示隐藏由 app.js 用 `[hidden]` 控制（`#screen-game` 可能用 `hidden`，也请保证 `[hidden]` 生效）。
- App.js 事件委托只认 `[data-action]`、`#join-form`、`#player-name`、`#join-code`、`#game-card`/`[data-game-id]` 等；不要给这些元素再绑定会 preventDefault/stopPropagation 的监听（ambient.js 不要抢这些事件）。
- 如果你想要额外的静态装饰层，放在 `#app` 内、各 screen 内都可以；避免挡住按钮（`pointer-events:none`）。
- 所有动态文本以 app.js 写入为准；index.html 里的占位文本只用于静态设计稿。
- 需要新增钩子或对上述结构有更好建议：消息 lead，别自行改 app.js。
