import { Hono } from 'hono';
import type { AppEnv, AuthUser } from '../env';
import { auditStmt } from '../lib/audit';
import {
  DUMMY_PASSWORD_HASH,
  decryptSecret,
  encryptSecret,
  generateTotpSecret,
  hashPassword,
  totpUri,
  validatePasswordStrength,
  verifyPassword,
  verifyTotp,
} from '../lib/crypto';
import { rateLimit } from '../lib/ratelimit';
import { createSession, destroySession } from '../lib/session';
import { getSetting } from '../lib/settings';
import { HttpError, addMinutes, clientIp, newId, nowIso } from '../lib/util';
import { body, z } from '../lib/validate';
import { requireAuth } from '../middleware/security';

const MAX_FAILED = 8;
const LOCK_MINUTES = 15;

export function serializeUser(u: AuthUser, extra: Record<string, unknown> = {}) {
  return {
    id: u.id,
    email: u.email,
    name: u.name,
    title: u.title,
    department: u.department,
    role: { id: u.roleId, key: u.roleKey, name: u.roleName },
    permissions: [...u.permissions].sort(),
    photoUrl: u.photoKey ? `/api/employees/${u.id}/photo` : null,
    mfaEnabled: u.mfaEnabled,
    isSubcontractor: u.isSubcontractor,
    ...extra,
  };
}

export const authRoutes = new Hono<AppEnv>();

authRoutes.get('/config', (c) =>
  c.json({
    appName: c.env.APP_NAME,
    entraEnabled: !!(c.env.ENTRA_TENANT_ID && c.env.ENTRA_CLIENT_ID && c.env.ENTRA_CLIENT_SECRET),
    environment: c.env.APP_ENV,
  }),
);

authRoutes.post('/login', async (c) => {
  const { email, password } = await body(
    c,
    z.object({ email: z.string().email().max(254), password: z.string().min(1).max(256) }),
  );
  const db = c.env.DB;
  const ip = clientIp(c.req.raw) ?? 'unknown';
  const emailKey = email.toLowerCase();

  // Per-IP throttle on every attempt; per-account protection is the failed-login lockout below.
  const ipLimit = await rateLimit(db, `login:ip:${ip}`, parseInt(c.env.LOGIN_IP_LIMIT ?? '30', 10), 900);
  if (!ipLimit.allowed) {
    c.header('Retry-After', String(ipLimit.retryAfter));
    throw new HttpError(429, 'Too many sign-in attempts. Please wait a few minutes and try again.', 'rate_limited');
  }

  const user = await db
    .prepare('SELECT id, password_hash, status, mfa_enabled, failed_logins, locked_until FROM users WHERE email = ?')
    .bind(emailKey)
    .first<{
      id: string;
      password_hash: string | null;
      status: string;
      mfa_enabled: number;
      failed_logins: number;
      locked_until: string | null;
    }>();

  const ua = (c.req.header('User-Agent') ?? '').slice(0, 300);
  const history = (userId: string | null, success: boolean, reason: string | null) =>
    db
      .prepare(
        'INSERT INTO login_history (id, user_id, email, success, reason, ip, user_agent, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .bind(newId('lgn'), userId, emailKey, success ? 1 : 0, reason, ip, ua, nowIso());

  // Always run a hash comparison so response timing does not reveal account existence.
  const ok = await verifyPassword(password, user?.password_hash ?? DUMMY_PASSWORD_HASH);

  if (!user || user.status !== 'active') {
    await history(user?.id ?? null, false, user ? 'inactive' : 'unknown_email').run();
    throw new HttpError(401, 'Incorrect email or password.', 'invalid_credentials');
  }
  if (user.locked_until && user.locked_until > nowIso()) {
    await history(user.id, false, 'locked').run();
    throw new HttpError(423, 'This account is temporarily locked after repeated failed sign-ins. Try again in 15 minutes.', 'locked');
  }
  if (!ok) {
    const failed = user.failed_logins + 1;
    const lock = failed >= MAX_FAILED ? addMinutes(new Date(), LOCK_MINUTES).toISOString() : null;
    await db.batch([
      db
        .prepare('UPDATE users SET failed_logins = ?, locked_until = ? WHERE id = ?')
        .bind(lock ? 0 : failed, lock, user.id),
      history(user.id, false, 'bad_password'),
    ]);
    throw new HttpError(401, 'Incorrect email or password.', 'invalid_credentials');
  }

  await db.batch([
    db.prepare('UPDATE users SET failed_logins = 0, locked_until = NULL, last_login_at = ? WHERE id = ?').bind(nowIso(), user.id),
    history(user.id, true, null),
  ]);
  await createSession(c, user.id, { mfaVerified: !user.mfa_enabled });
  return c.json({ ok: true, mfaRequired: !!user.mfa_enabled });
});

authRoutes.post('/logout', async (c) => {
  await destroySession(c);
  return c.json({ ok: true });
});

// Everything below requires a session.
authRoutes.use('/me', requireAuth);
authRoutes.use('/mfa/*', requireAuth);
authRoutes.use('/password', requireAuth);
authRoutes.use('/sessions', requireAuth);
authRoutes.use('/sessions/*', requireAuth);

authRoutes.get('/me', async (c) => {
  const user = c.get('user');
  const session = c.get('session');
  const required = await getSetting(c.env.DB, 'security.mfa_required_roles');
  const mustChange = await c.env.DB.prepare('SELECT must_change_password FROM users WHERE id = ?')
    .bind(user.id)
    .first<{ must_change_password: number }>();
  return c.json({
    user: serializeUser(user),
    mfaPending: user.mfaEnabled && !session.mfaVerified,
    mfaEnrollmentRequired: !user.mfaEnabled && Array.isArray(required) && required.includes(user.roleKey),
    mustChangePassword: !!mustChange?.must_change_password,
  });
});

authRoutes.post('/mfa/verify', async (c) => {
  const { code } = await body(c, z.object({ code: z.string().regex(/^\d{6}$/) }));
  const user = c.get('user');
  const db = c.env.DB;
  const lim = await rateLimit(db, `mfa:${user.id}`, 8, 300);
  if (!lim.allowed) throw new HttpError(429, 'Too many attempts. Wait a few minutes.', 'rate_limited');
  const row = await db.prepare('SELECT mfa_secret FROM users WHERE id = ?').bind(user.id).first<{ mfa_secret: string | null }>();
  if (!row?.mfa_secret) throw new HttpError(400, 'Multi-factor authentication is not set up.', 'mfa_not_setup');
  const secret = await decryptSecret(row.mfa_secret, c.env.ENCRYPTION_KEY);
  if (!(await verifyTotp(secret, code))) throw new HttpError(401, 'That code is not correct.', 'invalid_code');
  await db.prepare('UPDATE sessions SET mfa_verified = 1 WHERE id = ?').bind(c.get('session').id).run();
  return c.json({ ok: true });
});

authRoutes.post('/mfa/setup', async (c) => {
  const user = c.get('user');
  if (user.mfaEnabled) throw new HttpError(400, 'Multi-factor authentication is already enabled.');
  const secret = generateTotpSecret();
  await c.env.DB.prepare('UPDATE users SET mfa_secret = ? WHERE id = ?')
    .bind(await encryptSecret(secret, c.env.ENCRYPTION_KEY), user.id)
    .run();
  return c.json({ secret, uri: totpUri(secret, user.email) });
});

authRoutes.post('/mfa/enable', async (c) => {
  const { code } = await body(c, z.object({ code: z.string().regex(/^\d{6}$/) }));
  const user = c.get('user');
  const db = c.env.DB;
  const row = await db.prepare('SELECT mfa_secret FROM users WHERE id = ?').bind(user.id).first<{ mfa_secret: string | null }>();
  if (!row?.mfa_secret) throw new HttpError(400, 'Start setup first.');
  const secret = await decryptSecret(row.mfa_secret, c.env.ENCRYPTION_KEY);
  if (!(await verifyTotp(secret, code))) throw new HttpError(401, 'That code is not correct.', 'invalid_code');
  await db.batch([
    db.prepare('UPDATE users SET mfa_enabled = 1, updated_at = ? WHERE id = ?').bind(nowIso(), user.id),
    db.prepare('UPDATE sessions SET mfa_verified = 1 WHERE id = ?').bind(c.get('session').id),
    auditStmt(db, {
      actorId: user.id,
      action: 'user.mfa_enable',
      entityType: 'user',
      entityId: user.id,
      summary: `${user.name} enabled multi-factor authentication`,
      ip: clientIp(c.req.raw),
    }),
  ]);
  return c.json({ ok: true });
});

authRoutes.post('/mfa/disable', async (c) => {
  const { password } = await body(c, z.object({ password: z.string().min(1).max(256) }));
  const user = c.get('user');
  const db = c.env.DB;
  const row = await db.prepare('SELECT password_hash FROM users WHERE id = ?').bind(user.id).first<{ password_hash: string | null }>();
  if (!(await verifyPassword(password, row?.password_hash ?? null))) throw new HttpError(401, 'Password is not correct.');
  const required = await getSetting(db, 'security.mfa_required_roles');
  if (Array.isArray(required) && required.includes(user.roleKey)) {
    throw new HttpError(403, 'Your role requires multi-factor authentication.');
  }
  await db.batch([
    db.prepare('UPDATE users SET mfa_enabled = 0, mfa_secret = NULL WHERE id = ?').bind(user.id),
    auditStmt(db, {
      actorId: user.id,
      action: 'user.mfa_disable',
      entityType: 'user',
      entityId: user.id,
      summary: `${user.name} disabled multi-factor authentication`,
      ip: clientIp(c.req.raw),
    }),
  ]);
  return c.json({ ok: true });
});

authRoutes.post('/password', async (c) => {
  const { currentPassword, newPassword } = await body(
    c,
    z.object({ currentPassword: z.string().min(1).max(256), newPassword: z.string().max(256) }),
  );
  const user = c.get('user');
  const db = c.env.DB;
  const row = await db.prepare('SELECT password_hash FROM users WHERE id = ?').bind(user.id).first<{ password_hash: string | null }>();
  if (!(await verifyPassword(currentPassword, row?.password_hash ?? null))) {
    throw new HttpError(401, 'Current password is not correct.', 'invalid_credentials');
  }
  const weak = validatePasswordStrength(newPassword);
  if (weak) throw new HttpError(400, weak, 'weak_password');
  const sessionId = c.get('session').id;
  await db.batch([
    db
      .prepare('UPDATE users SET password_hash = ?, must_change_password = 0, updated_at = ? WHERE id = ?')
      .bind(await hashPassword(newPassword), nowIso(), user.id),
    // Sign out every other session after a password change.
    db.prepare('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND id != ? AND revoked_at IS NULL').bind(nowIso(), user.id, sessionId),
    auditStmt(db, {
      actorId: user.id,
      action: 'user.password_change',
      entityType: 'user',
      entityId: user.id,
      summary: `${user.name} changed their password`,
      ip: clientIp(c.req.raw),
    }),
  ]);
  return c.json({ ok: true });
});

authRoutes.get('/sessions', async (c) => {
  const user = c.get('user');
  const rows = await c.env.DB.prepare(
    `SELECT id, created_at, last_seen_at, ip, user_agent, client FROM sessions
      WHERE user_id = ? AND revoked_at IS NULL AND expires_at > ? AND idle_expires_at > ?
      ORDER BY last_seen_at DESC LIMIT 50`,
  )
    .bind(user.id, nowIso(), nowIso())
    .all<{ id: string }>();
  const current = c.get('session').id;
  // Session ids are token hashes; expose only a short prefix as a handle.
  return c.json({
    items: rows.results.map((r) => ({ ...r, id: r.id.slice(0, 16), current: r.id === current })),
  });
});

authRoutes.delete('/sessions/:handle', async (c) => {
  const user = c.get('user');
  const handle = c.req.param('handle');
  if (!/^[0-9a-f]{16}$/.test(handle)) throw new HttpError(400, 'Invalid session.');
  await c.env.DB.prepare('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND substr(id, 1, 16) = ? AND revoked_at IS NULL')
    .bind(nowIso(), user.id, handle)
    .run();
  return c.json({ ok: true });
});
