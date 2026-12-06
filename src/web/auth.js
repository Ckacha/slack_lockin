import { createHash, randomBytes } from 'node:crypto';
import * as db from '../db.js';

const LINK_MS = 10 * 60 * 1000;
const SESSION_MS = 7 * 24 * 60 * 60 * 1000;
const COOKIE = 'lockin_session';

export const SITE_URL = (process.env.SITE_URL || `http://localhost:${process.env.SITE_PORT || 8787}`).replace(/\/+$/, '');

const SECURE = SITE_URL.startsWith('https://');
const links = new Map(); 
const hash = (token) => createHash('sha256').update(token).digest('hex');
const newToken = () => randomBytes(32).toString('base64url');

export function createLoginLink(userId, now = Date.now()) {
  for (const [key, link] of links) if (link.expiresAt <= now) links.delete(key);
  const token = newToken();
  links.set(hash(token), { userId, expiresAt: now + LINK_MS });
  return `${SITE_URL}/login?token=${token}`;
}

export function redeemLoginLink(token, now = Date.now()) {
  if (!token) return null;
  const key = hash(token);
  const link = links.get(key);
  links.delete(key);
  if (!link || link.expiresAt <= now) return null;
  const session = newToken();
  db.createSession(hash(session), link.userId, now + SESSION_MS);
  return cookie(session, SESSION_MS / 1000);
}

const cookieToken = (header = '') =>
  header
    .split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${COOKIE}=`))
    ?.slice(COOKIE.length + 1);

export function sessionUser(cookieHeader, now = Date.now()) {
  const token = cookieToken(cookieHeader);
  return token ? (db.getSession(hash(token), now)?.user_id ?? null) : null;
}

export function endSession(cookieHeader) {
  const token = cookieToken(cookieHeader);
  if (token) db.deleteSession(hash(token));
  return cookie('', 0);
}

export const clearExpiredSessions = () => db.deleteExpiredSessions();

const cookie = (value, maxAge) =>
  `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${SECURE ? '; Secure' : ''}`;
