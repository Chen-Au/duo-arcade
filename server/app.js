import express from 'express';
import http from 'node:http';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { Server } from 'socket.io';
import QRCode from 'qrcode';
import { loadGames } from './games/registry.js';
import { createRoomManager, PRE_ROLL_MS, GRACE_MS } from './roomManager.js';
import { createSaveStore } from './saveStore.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const PUBLIC_DIR = path.join(ROOT, 'public');

export function lanUrls(port) {
  const urls = [];
  const interfaces = os.networkInterfaces();
  for (const entries of Object.values(interfaces)) {
    for (const entry of entries || []) {
      if (entry.family !== 'IPv4' || entry.internal) continue;
      if (!entry.address || entry.address.startsWith('169.254.')) continue;
      urls.push(`http://${entry.address}:${port}`);
    }
  }
  // 常见家用/办公网段优先
  const score = (u) => {
    if (/\/\/192\.168\./.test(u)) return 0;
    if (/\/\/10\./.test(u)) return 1;
    if (/\/\/172\.(1[6-9]|2\d|3[01])\./.test(u)) return 2;
    return 3;
  };
  return [...new Set(urls)].sort((a, b) => score(a) - score(b));
}

function listenOnce(server, port, host) {
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      server.off('error', onError);
      server.off('listening', onListening);
    };
    const onError = (err) => {
      cleanup();
      reject(err);
    };
    const onListening = () => {
      cleanup();
      resolve();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    try {
      server.listen(port, host);
    } catch (err) {
      cleanup();
      reject(err);
    }
  });
}

/**
 * 从首选端口开始监听；如果端口被别的程序占用，就自动顺延尝试下一个端口。
 * 例：3888 被占用 → 3889 → 3890 … 最多尝试 tries 个（默认 20 个）。
 * 用同一个 httpServer / Socket.IO 实例重试；所有对外 URL 都取实际监听端口。
 */
export async function listenWithFallback(server, { port = 3888, host = '0.0.0.0', tries = 20, logger = console } = {}) {
  const numeric = Number(port);
  const startPort = Number.isInteger(numeric) && numeric >= 0 ? numeric : 3888;
  const maxTries = Math.max(1, Math.min(100, Number.isFinite(Number(tries)) ? Math.floor(Number(tries)) : 20));

  if (startPort === 0) {
    await listenOnce(server, 0, host);
    return server.address().port;
  }

  let lastError = null;
  for (let i = 0; i < maxTries; i += 1) {
    const candidate = startPort + i;
    if (candidate > 65535) break;
    try {
      await listenOnce(server, candidate, host);
      return server.address().port;
    } catch (err) {
      lastError = err;
      const retryable = err?.code === 'EADDRINUSE' || err?.code === 'EACCES';
      if (!retryable || i === maxTries - 1 || candidate === 65535) break;
      const next = candidate + 1;
      try {
        const log = typeof logger.warn === 'function' ? logger.warn.bind(logger) : console.warn;
        log(`⚠️ 端口 ${candidate} 已被占用，自动切换到端口 ${next}…`);
      } catch {
        /* 日志失败不影响重试 */
      }
    }
  }

  const detail = lastError?.message || '未知错误';
  const err = new Error(`端口 ${startPort} 起连续 ${maxTries} 个端口都无法使用（${detail}）。可用 set PORT=xxxxx 指定别的起始端口。`);
  if (lastError?.code) err.code = lastError.code;
  throw err;
}

export async function startServer(options = {}) {
  const logger = options.logger || console;
  const envPort = process.env.PORT !== undefined && process.env.PORT !== '' ? Number(process.env.PORT) : 3888;
  const rawPort = options.port ?? envPort;
  const requestedPort = Number.isInteger(Number(rawPort)) && Number(rawPort) >= 0 ? Number(rawPort) : 3888;
  const portTries = options.portTries ?? 20;
  const host = options.host || '0.0.0.0';
  const games = options.games instanceof Map ? options.games : await loadGames({ logger });
  // 长线游戏共享存档：默认写到项目内 server/data_local/saves.json，可用 DUO_SAVE_FILE 指向别处。
  // 测试传 saveFile: null 使用纯内存存档，不碰正式存档。
  const saveFile =
    options.saveFile === null
      ? null
      : options.saveFile ?? process.env.DUO_SAVE_FILE ?? path.join(ROOT, 'server', 'data_local', 'saves.json');
  const saveStore = options.saveStore || createSaveStore({ file: saveFile, logger });
  const app = express();
  const httpServer = http.createServer(app);
  const io = new Server(httpServer, {
    cors: { origin: true, credentials: false },
    maxHttpBufferSize: 1_000_000,
    pingInterval: 8000,
    pingTimeout: 6000,
    transports: ['websocket', 'polling'],
  });

  app.disable('x-powered-by');
  app.use(express.json({ limit: '32kb' }));

  app.get('/api/health', (req, res) => {
    res.json({ ok: true, name: 'duo-arcade', uptime: process.uptime(), ...roomManager.roomSummary() });
  });

  app.get('/api/info', (req, res) => {
    const port = httpServer.address()?.port || requestedPort;
    const urls = lanUrls(port);
    const localUrl = `http://localhost:${port}`;
    res.json({
      name: 'duo-arcade',
      title: '双人电玩街',
      port,
      localUrl,
      urls,
      preferredUrl: urls[0] || localUrl,
      lan: urls.length > 0,
      preRollMs: options.preRollMs ?? PRE_ROLL_MS,
      graceMs: options.graceMs ?? GRACE_MS,
      games: [...games.values()].map((g) => ({ id: g.id, title: g.title, tickRate: g.tickRate })),
    });
  });

  app.get('/api/qr', async (req, res) => {
    const text = typeof req.query.text === 'string' ? req.query.text.slice(0, 500) : '';
    if (!text) return res.status(400).json({ ok: false, error: 'missing text' });
    try {
      const svg = await QRCode.toString(text, {
        type: 'svg',
        margin: 1,
        width: 360,
        errorCorrectionLevel: 'M',
        color: { dark: '#07060f', light: '#fff4e6' },
      });
      res.type('image/svg+xml').set('Cache-Control', 'public, max-age=300').send(svg);
    } catch (err) {
      res.status(500).json({ ok: false, error: 'qr failed' });
    }
  });

  app.use(
    express.static(PUBLIC_DIR, {
      extensions: ['html'],
      etag: true,
      lastModified: true,
      setHeaders(res, filePath) {
        if (/\.(html?|js|mjs|css)$/i.test(filePath)) {
          res.setHeader('Cache-Control', 'no-store');
        }
      },
    })
  );

  app.use((req, res) => {
    if (req.path.startsWith('/api/')) return res.status(404).json({ ok: false, error: 'not found' });
    return res.status(404).type('text/plain; charset=utf-8').send('404 · 这条街没有这家店');
  });

  const roomManager = createRoomManager(io, games, {
    preRollMs: options.preRollMs,
    graceMs: options.graceMs,
    now: options.now,
    seed: options.seed,
    logger,
    saveStore,
  });

  const port = await listenWithFallback(httpServer, {
    port: requestedPort,
    host,
    tries: portTries,
    logger,
  });
  const urls = lanUrls(port);

  async function close() {
    roomManager.close();
    await new Promise((resolve) => io.close(() => resolve()));
    await new Promise((resolve) => {
      if (!httpServer.listening) return resolve();
      httpServer.close(() => resolve());
    });
  }

  return {
    app,
    httpServer,
    io,
    games,
    roomManager,
    saveStore,
    saveFile: saveStore.file,
    port,
    requestedPort,
    host,
    urls,
    localUrl: `http://localhost:${port}`,
    close,
  };
}
