import type { Context } from 'hono';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import type { AppEnv, Env } from '../env';
import { randomToken, sha256Hex } from './crypto';
import { addMinutes, clientIp, nowIso } from './util';

/**
 * Session cookies: random 256-bit token, HttpOnly, SameSite=Lax, Secure on HTTPS
 * (with the __Host- prefix so it cannot be set by subdomains). Only the SHA-256
 * hash of the token is stored in D1, so a database leak does not expose sessions.
 */
const SECURE_NAME = '__Host-dgc_session';
const DEV_NAME = 'dgc_session';

function isSecure(c: Context) {
  return new URL(c.req.url).protocol === 'https:';
}

export function readSessionToken(c: Context): string | undefined {
  return getCookie(c, SECURE_NAME) ?? getCookie(c, DEV_NAME);
}

export async function createSession(
  c: Context<AppEnv>,
  userId: string,
  opts: { mfaVerified: boolean },
): Promise<void> {
  const env = c.env as Env;
  const token = randomToken(32);
  const id = await sha256Hex(token);
  const now = new Date();
  const idle = parseInt(env.SESSION_IDLE_MINUTES || '720', 10);
  const absHours = parseInt(env.SESSION_ABSOLUTE_HOURS || '168', 10);
  const expires = addMinutes(now, absHours * 60);
  const client = c.req.header('X-DGC-Client') === 'desktop' ? 'desktop' : 'web';
  await env.DB.prepare(
    `INSERT INTO sessions (id, user_id, created_at, last_seen_at, expires_at, idle_expires_at, mfa_verified, ip, user_agent, client)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      id,
      userId,
      now.toISOString(),
      now.toISOString(),
      expires.toISOString(),
      addMinutes(now, idle).toISOString(),
      opts.mfaVerified ? 1 : 0,
      clientIp(c.req.raw),
      (c.req.header('User-Agent') ?? '').slice(0, 300),
      client,
    )
    .run();

  const secure = isSecure(c);
  setCookie(c, secure ? SECURE_NAME : DEV_NAME, token, {
    httpOnly: true,
    secure,
    sameSite: 'Lax',
    path: '/',
    expires,
  });
}

export interface SessionRow {
  id: string;
  user_id: string;
  expires_at: string;
  idle_expires_at: string;
  last_seen_at: string;
  mfa_verified: number;
  revoked_at: string | null;
}

export async function lookupSession(c: Context<AppEnv>): Promise<SessionRow | null> {
  const token = readSessionToken(c);
  if (!token || token.length > 100) return null;
  const id = await sha256Hex(token);
  const row = await c.env.DB.prepare(
    'SELECT id, user_id, expires_at, idle_expires_at, last_seen_at, mfa_verified, revoked_at FROM sessions WHERE id = ?',
  )
    .bind(id)
    .first<SessionRow>();
  if (!row || row.revoked_at) return null;
  const now = nowIso();
  if (row.expires_at < now || row.idle_expires_at < now) return null;

  // Slide the idle window, at most once a minute to limit writes.
  if (Date.now() - Date.parse(row.last_seen_at) > 60_000) {
    const idle = parseInt(c.env.SESSION_IDLE_MINUTES || '720', 10);
    await c.env.DB.prepare('UPDATE sessions SET last_seen_at = ?, idle_expires_at = ? WHERE id = ?')
      .bind(now, addMinutes(new Date(), idle).toISOString(), row.id)
      .run();
  }
  return row;
}

export async function destroySession(c: Context<AppEnv>): Promise<void> {
  const token = readSessionToken(c);
  if (token) {
    const id = await sha256Hex(token);
    await c.env.DB.prepare('UPDATE sessions SET revoked_at = ? WHERE id = ?').bind(nowIso(), id).run();
  }
  deleteCookie(c, SECURE_NAME, { path: '/', secure: true });
  deleteCookie(c, DEV_NAME, { path: '/' });
}
