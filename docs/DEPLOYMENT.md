# 部署指南：GitHub Pages 静态试玩 + 完整联机版

> 仓库：<https://github.com/Chen-Au/duo-arcade>  
> GitHub Pages：<https://chen-au.github.io/duo-arcade/>  
> 在线可玩：《万物皆可借》**本地分屏版**（两只手柄，或 1 只手柄 + 键盘/鼠标；本地同屏，无需服务器）  
> 完整版（2D 电玩街 14 款 + 3D 冒险局域网 + 本地存档）必须运行 Node/Socket.IO 服务器。

## 1. 为什么不能整套放在 GitHub Pages？

GitHub Pages 只提供静态文件（HTML/CSS/JS/图片），**不运行 Node、不维持 WebSocket、不能写 `saves.json`**。本项目的：

- 2D 电玩街 14 款机台（服务器权威模拟、房间码/QR/邀请链接、Spectate/重赛、断线重连、长线存档、玩家 ID）
- 3D 冒险的**局域网双人**（room:create/join/start、服务器 60Hz tick、game:state 同步）
- 二维码 `/api/qr`、服务器信息 `/api/info`、本地存档文件

都依赖 `server/index.js` 里的 Express + Socket.IO。

因此仓库采用双轨：

| 轨道 | 内容 | 位置 |
|---|---|---|
| **GitHub Pages（静态）** | 项目展示页 + 3D 冒险**本地同屏**版（静态模式下自动隐藏局域网入口、不发起任何服务器请求） | 分支 `gh-pages`，由 `scripts/build-pages.mjs` 从 `pages/` + `public/adventure/` 构建 |
| **完整版（Node 服务）** | 14 款 2D 机台 + 3D 冒险局域网 + 存档 + 旧版归档 | 分支 `main`；本地 `npm start`，或部署到 Render/Railway/Fly/VPS |

3D 冒险的本地同屏模式本来就把 `shared/sim.js` 放在浏览器端运行；所以静态版可以完整玩这一种模式（三幕、小游戏、终章、结算、失败复活都在浏览器内完成）。静态版支持两只手柄，或 **1 只手柄 + 键盘/鼠标**（键盘/鼠标 → P1 小取，唯一手柄 → P2 小予；0 只手柄不能开始）；局域网双人则必须用完整版。

## 2. 本地/局域网启动完整版（推荐日常使用）

```powershell
npm install
npm start
```

- 终端会输出本机地址（默认从 `http://localhost:3888` 起；被占用会自动顺延到 3889…）与局域网地址。
- 两台设备连同一个 Wi-Fi：一台「包场开玩」，另一台扫二维码/输 4 位暗号或打开邀请链接。
- 3D 冒险：首页「冒险剧场」卡片，或首页接手柄按 OPTIONS；其「本地同屏」不依赖服务器，但完整版仍会运行服务器供局域网模式使用。
- Windows 也可以双击根目录 `start.bat`。
- 长线存档与玩家 ID 写在 `server/data_local/saves.json`（已在 `.gitignore` 中，不会提交）。

## 3. 公网完整联机版（Render / Railway / Fly / VPS）

### Render（仓库已带 `render.yaml`）

1. 登录 <https://render.com/>，用 GitHub 授权。
2. **New → Blueprint** → 选择仓库 `Chen-Au/duo-arcade`；Render 会读取根目录的 `render.yaml`。
3. 确认创建 Web Service（Runtime: Node；Build: `npm ci --omit=dev`；Start: `npm start`；健康检查 `/api/health`）。
4. 部署完成后 Render 会给出 `https://<service>.onrender.com` 地址；打开后就是完整版，WebSocket 由 Render 支持。
5. 免费实例空闲时会休眠，首次唤醒较慢；`server/data_local/saves.json` 位于临时文件系统，**重启/重新部署后会丢**。正式长期使用请挂持久磁盘，或定期备份该文件；2D 长线进度本身也依赖本机存档。

### 其他支持 Node 24 + WebSocket 的平台

- 通用启动：`npm ci --omit=dev && npm start`，平台通过 `PORT` 环境变量指定端口（`server/index.js` 已读取 `process.env.PORT`）。
- 需要支持 **WebSocket（Socket.IO）** 与长连接；纯静态托管、仅 HTTP 的 Serverless 函数不适合。
- 仓库也提供 `Dockerfile`（`docker build -t duo-arcade . && docker run -p 3888:3888 duo-arcade`）。
- 部署后建议把 `DUO_OPEN=0`（默认；不自动弹浏览器），公网 TLS 由平台提供。

### 安全提示

- 项目没有账号体系，知道 4 位房间码的人可以尝试加入；请勿用于承载敏感内容。
- `/api/info` 默认返回本机可访问地址与局域网地址；公网部署时由平台网络决定。
- 房间/玩家数据仅在内存中存在，服务器重启即清空；只有长线存档写盘（如平台提供持久磁盘）。

## 4. 更新 GitHub Pages 静态站

静态站由 `site/` 产物发布到 `gh-pages` 分支；修改 `pages/`、`public/adventure/` 或截图后重新构建：

```powershell
node scripts/build-pages.mjs
```

然后把 `site/` 的内容发布到 `gh-pages`（或在 GitHub 上手动上传 `site/` 到 `gh-pages` 分支根目录）。仓库 `main` 不提交 `site/`（已在 `.gitignore`）。构建脚本会：

- 生成展示页（14 款 2D 封面、3D 冒险截图、说明、部署入口）
- 复制 `public/adventure/` 并做静态化：移除 Socket.IO 脚本、把 `href="/"` 改成 `../`、注入 `window.__ADVENTURE_STATIC__ = true;`
- 静态模式下 `shell.js` 不请求 `/api/info`、不连接 Socket.IO、隐藏局域网入口，只保留「本地同屏」。

### Pages 设置（GitHub 网页）

- Settings → Pages → Source: **Deploy from a branch** → Branch: `gh-pages` / `(root)` → Save。
- 站点地址：<https://chen-au.github.io/duo-arcade/>；3D 冒险本地试玩：<https://chen-au.github.io/duo-arcade/adventure/>。
- 首次发布后可能需要 1–2 分钟生效。

> 如果以后把项目改名/转到组织，请同步修改 `pages/index.html` 里 GitHub 链接与 `README.md` 的在线地址；`scripts/build-pages.mjs` 不需要改。

## 5. 静态版与完整版差异（验收视角）

| 能力 | GitHub Pages 静态版 | 完整版（本地/Node 主机） |
|---|---|---|
| 3D 冒险本地同屏（两只手柄，或 1 只手柄 + 键盘/鼠标） | ✅ | ✅ |
| 3D 冒险局域网双人、房间/QR | ❌（入口隐藏并说明） | ✅ |
| 2D 电玩街 14 款 | ❌ 仅展示封面 | ✅ |
| 本地存档 / 玩家 ID | ❌ | ✅ |
| 首页电玩街完整大厅 | ❌ 用展示页替代 | ✅ |
| 自动通关/手柄/3D 验收 | 静态版只做本地试玩抽检；完整证据见 `docs/adventure/QA.md` | 同左 |

## 6. 已发布状态与在线验证（2026-12-25）

- 仓库：<https://github.com/Chen-Au/duo-arcade>（公开；`main` 为完整源码，`gh-pages` 为静态站）。
- GitHub Pages：<https://chen-au.github.io/duo-arcade/>，状态 `built`。
- 在线验证（Edge/Playwright，真实公网页面）：
  - 展示页：14 张 2D 机台卡全部渲染，20 张图片加载成功（滚动后 lazy 图全部 `complete`），0 console error / 0 pageerror / 0 HTTP≥400。
  - 在线冒险：`/duo-arcade/adventure/` 首页加载成功，局域网按钮隐藏并显示静态版说明；打开本地同屏、两只虚拟手柄开始后进入 `playing`，真实 3D 渲染器 `rendererFallback=false`，canvas 1440×900，0 error。
  - **单手柄 + 键盘在线验证（2026-12-25 14:0x 更新后）**：用 1 只虚拟手柄 + 键盘打开线上冒险，页面显示「键盘 / 鼠标 → P1、手柄（唯一）→ P2」且开始按钮可用；开局后键盘 W 只让 P1 小取移动（约 3.8m）、单手柄左摇杆只让 P2 小予移动（约 3.5m），0 console/page error。在线版与完整版共用同一套 `shell.js` / `input.js`，所以本地完整版同样可用该模式（`e2e-local-keyboard` 10/10 已验证）。
  - `../` 返回链接正确指向展示页；Socket.IO / `/api/info` 不再被请求。
- 完整版（2D 机台 + 局域网）仍以本地/自建 Node 主机为准；本仓库没有、也不应在 GitHub Pages 上运行服务器进程。Render Blueprint 尚未替你登录部署（需要你的 Render 账号授权；见 §3）。

## 7. 无需服务器的快速检查

- 本地预览静态站：`node scripts/build-pages.mjs` 后用任意静态服务器指向 `site/`，例如 `npx serve site`（若可用）；在线版本以 `https://chen-au.github.io/duo-arcade/` 为准。
- 本地完整版：`npm test`、`npm run test:e2e`、`node scripts/adventure/e2e-flow.mjs` 等，见 README / QA 文档。

---

*GitHub Pages 不是服务器；完整版需要 Node/WebSocket 主机。这个页面把能在浏览器里独立运行的部分做得尽量完整，其余的保持原样并说明清楚。*
