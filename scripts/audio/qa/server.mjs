// 本地静态服务器：用于音频 QA（仅 scripts/audio/qa 下使用，不属于产品服务器）。
// 用法：node scripts/audio/qa/server.mjs [port]
//   /            -> scripts/audio/qa/index.html
//   /qa/files/*  -> scripts/audio/qa/*
//   /js/*        -> public/js/*
//   /audio/*     -> public/audio/*
//   /art/*       -> public/art/*
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..', '..');
const PUBLIC_DIR = path.join(ROOT, 'public');
const QA_DIR = __dirname;
const PORT = Number(process.argv[2] || process.env.QA_PORT || 3901);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
};

function send(res, code, body, type = 'text/plain; charset=utf-8', extra = {}) {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store', ...extra });
  res.end(body);
}

const server = http.createServer((req, res) => {
  try {
    const u = new URL(req.url, 'http://localhost');
    let pathname = decodeURIComponent(u.pathname);
    let file;
    if (pathname === '/') {
      file = path.join(QA_DIR, 'index.html');
    } else if (pathname.startsWith('/qa/files/')) {
      file = path.join(QA_DIR, pathname.slice('/qa/files/'.length));
    } else if (pathname === '/qa' || pathname === '/qa/') {
      file = path.join(QA_DIR, 'index.html');
    } else {
      // 白名单前缀映射到 public
      const m = pathname.match(/^\/(js|audio|art|css)\//);
      if (!m) return send(res, 404, 'not found: ' + pathname);
      file = path.join(PUBLIC_DIR, pathname);
    }
    const resolved = path.resolve(file);
    const allowed = resolved.startsWith(path.resolve(QA_DIR) + path.sep) || resolved === path.resolve(QA_DIR, 'index.html') || resolved.startsWith(path.resolve(PUBLIC_DIR) + path.sep);
    if (!allowed) return send(res, 403, 'forbidden');
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) return send(res, 404, 'not found: ' + pathname);
    const ext = path.extname(resolved).toLowerCase();
    const buf = fs.readFileSync(resolved);
    send(res, 200, buf, MIME[ext] || 'application/octet-stream');
  } catch (err) {
    send(res, 500, 'error: ' + (err && err.message ? err.message : err));
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`[audio-qa] http://127.0.0.1:${PORT}/`);
});
