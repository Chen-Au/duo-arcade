import { spawn } from 'node:child_process';
import { startServer } from './app.js';

function openBrowser(url) {
  try {
    if (process.platform === 'win32') {
      spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore' }).unref();
    } else if (process.platform === 'darwin') {
      spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
    } else {
      spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
    }
  } catch {
    /* 打开浏览器失败不影响服务器 */
  }
}

const port = Number(process.env.PORT) || 3888;
const autoOpen = process.env.DUO_OPEN === '1';

let server;
try {
  server = await startServer({ port, host: '0.0.0.0' });
} catch (err) {
  console.error(`\n启动失败：${err?.message || err}`);
  console.error('可以换一个起始端口再试：  set PORT=4000 && npm start\n');
  process.exit(1);
}

const gameList = [...server.games.values()].map((g) => g.title || g.id);
const shifted = server.requestedPort !== 0 && server.requestedPort !== server.port;
const line = '─'.repeat(58);
console.log(`\n┌${line}┐`);
console.log('   🕹  双人电玩街 · DUO ARCADE  今晚，只为你俩营业。');
console.log(`├${line}┤`);
console.log(`   本机打开   ${server.localUrl}${shifted ? `   （${server.requestedPort} 被占用，已自动改用 ${server.port}）` : ''}`);
if (server.urls.length) {
  for (const url of server.urls) console.log(`   局域网     ${url}   ← 另一台设备用这个`);
  console.log('   提示       两台设备连同一个 Wi-Fi；首次启动如弹出防火墙，请允许 Node.js 访问。');
} else {
  console.log('   未检测到局域网地址：请检查网络连接，或让另一台设备连接同一 Wi-Fi 后再试。');
}
console.log(`   机台       ${gameList.length ? gameList.join(' / ') : '（等待游戏模块加载）'}`);
console.log(`├${line}┤`);
console.log('   玩法       一个人点「包场开玩」，另一个人输入 4 位房间码 / 扫二维码加入。');
console.log('   停止       按 Ctrl + C。');
console.log(`└${line}┘\n`);

if (autoOpen) openBrowser(server.localUrl);

async function shutdown() {
  try {
    await server.close();
  } catch {
    /* ignore */
  }
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
