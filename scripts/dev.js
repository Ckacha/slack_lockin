import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, resolve, sep } from 'node:path';

process.loadEnvFile?.('.env');

const SITE_DIR = resolve('site');
const SITE_PORT = Number(process.env.SITE_PORT) || 8787;
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
};

const bot = spawn(process.execPath, ['--env-file=.env', '--watch', 'src/app.js'], { stdio: 'inherit' });
bot.on('exit', (code) => process.exit(code ?? 0));

async function findFile(urlPath) {
  const base = normalize(join(SITE_DIR, decodeURIComponent(urlPath)));
  if (base !== SITE_DIR && !base.startsWith(SITE_DIR + sep)) return null;
  for (const candidate of [base, `${base}.html`, join(base, 'index.html')]) {
    const info = await stat(candidate).catch(() => null);
    if (info?.isFile()) return candidate;
  }
  return null;
}

createServer(async (req, res) => {
  try {
    const file = await findFile(new URL(req.url, 'http://localhost').pathname);
    if (!file) {
      res.writeHead(404, { 'content-type': 'text/plain' }).end('not found');
      return;
    }
    res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store' });
    res.end(await readFile(file));
  } catch {
    res.writeHead(400, { 'content-type': 'text/plain' }).end('bad request');
  }
}).listen(SITE_PORT, () => console.log(`site preview: http://localhost:${SITE_PORT}`));

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    bot.kill(signal);
    process.exit(0);
  });
}
