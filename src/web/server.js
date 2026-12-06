import { createServer } from 'node:http';
import { Readable } from 'node:stream';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { isOwner } from '../admins.js';
import { getCheckin, getLockin, recentSessions } from '../db.js';
import { isProofType, openVideo } from '../checkins.js';
import { SITE_URL, clearExpiredSessions, endSession, redeemLoginLink, sessionUser } from './auth.js';
import * as pages from './pages.js';

const PORT = Number(process.env.SITE_PORT) || 8787;
const SITE_DIR = resolve('site');
const SESSION_LIMIT = 50;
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
const SECURITY_HEADERS = {
  'content-security-policy':
    "default-src 'self'; style-src 'self'; img-src 'self'; media-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
};
const PRIVATE = { 'cache-control': 'no-store' };

const sendHtml = (res, code, html, headers = {}) =>
  res.writeHead(code, { ...SECURITY_HEADERS, ...PRIVATE, 'content-type': TYPES['.html'], ...headers }).end(html);

async function readForm(req, limit = 4096) {
  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (body.length > limit) throw new Error('form too large');
  }
  return new URLSearchParams(body);
}

async function findFile(urlPath) {
  const base = normalize(join(SITE_DIR, decodeURIComponent(urlPath)));
  if (base !== SITE_DIR && !base.startsWith(SITE_DIR + sep)) return null;
  for (const candidate of [base, `${base}.html`, join(base, 'index.html')]) {
    const info = await stat(candidate).catch(() => null);
    if (info?.isFile()) return candidate;
  }
  return null;
}

async function serveStatic(res, path) {
  const file = await findFile(path);
  if (!file) return res.writeHead(404, { 'content-type': 'text/plain' }).end('not found');
  res.writeHead(200, { ...SECURITY_HEADERS, 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' });
  res.end(await readFile(file));
}

async function streamVideo(req, res, client, checkinId) {
  const opened = await openVideo({ client, token: process.env.SLACK_BOT_TOKEN, checkinId, range: req.headers.range });
  if (!opened) return res.writeHead(404, PRIVATE).end();
  const { file, res: upstream } = opened;
  const headers = {
    ...PRIVATE,
    'x-content-type-options': 'nosniff',
    'content-type': isProofType(file.mimetype) ? file.mimetype : 'application/octet-stream',
  };
  if (!isProofType(file.mimetype)) headers['content-disposition'] = 'attachment';
  for (const name of ['content-length', 'content-range', 'accept-ranges']) {
    const value = upstream.headers.get(name);
    if (value) headers[name] = value;
  }
  res.writeHead(upstream.status, headers);
  const body = Readable.fromWeb(upstream.body);
  res.on('close', () => body.destroy());
  body.pipe(res);
}

async function handle(req, res, client) {
  const { pathname: path, searchParams } = new URL(req.url, 'http://localhost');

  if (path === '/login') {
    if (req.method !== 'POST') return sendHtml(res, 200, pages.loginPage(searchParams.get('token') ?? ''));
    const setCookie = redeemLoginLink((await readForm(req)).get('token'));
    if (!setCookie) return sendHtml(res, 400, pages.badLink());
    return res.writeHead(303, { ...PRIVATE, 'set-cookie': setCookie, location: '/videos' }).end();
  }

  if (path === '/logout' && req.method === 'POST') {
    return res.writeHead(303, { ...PRIVATE, 'set-cookie': endSession(req.headers.cookie), location: '/' }).end();
  }

  if (path === '/videos' || path.startsWith('/videos/')) {
    if (!isOwner(sessionUser(req.headers.cookie))) return sendHtml(res, 401, pages.loginNeeded());
    if (path === '/videos') return sendHtml(res, 200, await pages.videoList(client, recentSessions(SESSION_LIMIT)));

    const match = path.match(/^\/videos\/(\d+)(\/file)?$/);
    const checkin = match && getCheckin(Number(match[1]));
    if (!checkin?.submitted_at) return sendHtml(res, 404, pages.message('not found', 'There is no check-in with that number.'));
    if (match[2]) return streamVideo(req, res, client, checkin.id);
    return sendHtml(res, 200, await pages.videoPage(client, checkin, getLockin(checkin.lockin_id)));
  }

  return serveStatic(res, path);
}
export function startWebServer(client, logger) {
  clearExpiredSessions();
  createServer((req, res) => {
    handle(req, res, client).catch((err) => {
      logger.warn(`site: ${req.method} ${req.url?.split('?')[0]} failed: ${err.data?.error ?? err.message}`);
      if (!res.headersSent) res.writeHead(500, { 'content-type': 'text/plain' }).end('something went wrong');
      else res.destroy();
    });
  }).listen(PORT, () => logger.info(`site running at ${SITE_URL}`));
}
