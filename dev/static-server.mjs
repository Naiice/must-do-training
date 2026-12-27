// เซิร์ฟเวอร์ไฟล์สำหรับทดสอบในเครื่อง (เบราว์เซอร์อนุญาตกล้องบน localhost)
import http from 'node:http';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { join, normalize, extname, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../public', import.meta.url));
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.wasm': 'application/wasm', '.woff2': 'font/woff2' };
export async function serveStatic(req, res) {
  const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  const file = normalize(join(root, path === '/' ? 'index.html' : path));
  const info = file.startsWith(root + sep) && await stat(file).catch(() => null);
  if (!info || !info.isFile()) { res.writeHead(404).end(); return; }
  res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream', 'content-length': info.size, 'cache-control': 'no-cache' });
  createReadStream(file).pipe(res);
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = +process.env.PORT || 4173;
  http.createServer((q, s) => serveStatic(q, s).catch(() => s.writeHead(500).end())).listen(port, '127.0.0.1', () => console.log(`http://localhost:${port}`));
}
