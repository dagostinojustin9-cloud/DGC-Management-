import type { Context, MiddlewareHandler } from 'hono';
import type { AppEnv } from '../env';
import { loadAuthUser } from '../lib/authz';
import { lookupSession } from '../lib/session';
import { HttpError } from '../lib/util';
import { getSetting } from '../lib/settings';

/** Security headers for API responses (static asset headers live in apps/web/public/_headers). */
export const securityHeaders: MiddlewareHandler<AppEnv> = async (c, next) => {
  await next();
  if (c.res.status === 101) return; // WebSocket upgrade responses have immutable headers
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('Referrer-Policy', 'strict-origin-when-cross-origin');
  // File previews may be framed by our own pages; everything else may not be framed at all.
  if (!c.res.headers.has('X-Frame-Options')) c.header('X-Frame-Options', 'DENY');
  if (!c.res.headers.has('Cache-Control')) c.header('Cache-Control', 'no-store');
  if (new URL(c.req.url).protocol === 'https:') {
    c.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
};

/**
 * CSRF defence for state-changing requests: the browser-supplied Origin must be the
 * API's own origin or an allow-listed one, and the request must carry the
 * X-DGC-Client header (which a cross-site form post cannot set). Session cookies
 * are also SameSite=Lax.
 */
export function originAllowed(c: Context<AppEnv>, origin: string | undefined): boolean {
  if (!origin) return true;
  const self = new URL(c.req.url).origin;
  const allowed = new Set([self, ...(c.env.ALLOWED_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean)]);
  return allowed.has(origin);
}

export const csrf: MiddlewareHandler<AppEnv> = async (c, next) => {
  const m = c.req.method;
  if (m === 'GET' || m === 'HEAD' || m === 'OPTIONS') return next();
  if (!originAllowed(c, c.req.header('Origin'))) throw new HttpError(403, 'Cross-origin request blocked.', 'csrf');
  if (!c.req.header('X-DGC-Client')) throw new HttpError(403, 'Missing client header.', 'csrf');
  return next();
};

const MFA_EXEMPT = ['/api/auth/me', '/api/auth/logout', '/api/auth/mfa/verify', '/api/auth/mfa/setup', '/api/auth/mfa/enable'];

/** Requires a valid session; loads the user and their permissions on every request. */
export const requireAuth: MiddlewareHandler<AppEnv> = async (c, next) => {
  const s = await lookupSession(c);
  if (!s) throw new HttpError(401, 'Please sign in.', 'unauthenticated');
  const user = await loadAuthUser(c.env.DB, s.user_id);
  if (!user) throw new HttpError(401, 'Your account is not active.', 'unauthenticated');
  const path = new URL(c.req.url).pathname;
  if (user.mfaEnabled && !s.mfa_verified && !MFA_EXEMPT.includes(path)) {
    throw new HttpError(401, 'Multi-factor verification required.', 'mfa_required');
  }
  if (!user.mfaEnabled && !MFA_EXEMPT.includes(path)) {
    const required = await getSetting(c.env.DB, 'security.mfa_required_roles');
    if (Array.isArray(required) && required.includes(user.roleKey)) {
      throw new HttpError(403, 'Your role requires multi-factor authentication. Please set it up.', 'mfa_enrollment_required');
    }
  }
  c.set('user', user);
  c.set('session', { id: s.id, mfaVerified: !!s.mfa_verified });
  return next();
};
