import { Hono } from 'hono';
import type { AppEnv, Env } from './env';
import { HttpError } from './lib/util';
import { csrf, requireAuth, securityHeaders } from './middleware/security';
import { adminRoutes } from './routes/admin';
import { authRoutes } from './routes/auth';
import { dashboardRoutes } from './routes/dashboard';
import { notificationRoutes } from './routes/notifications';
import { registerModuleRoutes } from './routes/modules';
import { signedFileRoutes } from './routes/files';
import { runFrequentJobs, runScheduledJobs } from './jobs';
import { deliverPending } from './lib/delivery';

export { CollabRoom } from './collab';

const app = new Hono<AppEnv>();

app.use('/api/*', securityHeaders);
app.use('/api/*', csrf);

app.get('/api/health', (c) => c.json({ ok: true, app: c.env.APP_NAME, time: new Date().toISOString() }));

app.route('/api/auth', authRoutes);
// Short-lived signed downloads and integration callbacks authenticate themselves.
app.route('/api/files/s', signedFileRoutes);

// Everything else under /api requires a signed-in user.
const api = new Hono<AppEnv>();
api.use('*', requireAuth);
// After any successful change, hand new notifications to email / text delivery in the background.
api.use('*', async (c, next) => {
  await next();
  if (c.req.method !== 'GET' && c.res.status < 400) {
    try {
      c.executionCtx.waitUntil(deliverPending(c.env).catch((e) => console.error('delivery', e)));
    } catch {
      /* no execution context (unit tests) */
    }
  }
});
api.route('/dashboard', dashboardRoutes);
api.route('/notifications', notificationRoutes);
api.route('/admin', adminRoutes);
registerModuleRoutes(api);
app.route('/api', api);

app.notFound((c) => {
  if (c.req.path.startsWith('/api/')) return c.json({ error: 'Not found', code: 'not_found' }, 404);
  return c.env.ASSETS ? c.env.ASSETS.fetch(c.req.raw) : c.text('Not found', 404);
});

app.onError((err, c) => {
  if (err instanceof HttpError) {
    return c.json({ error: err.message, code: err.code }, err.status as 400);
  }
  console.error('Unhandled error', err);
  return c.json({ error: 'Something went wrong on the server. The problem has been logged.', code: 'internal' }, 500);
});

export default {
  fetch: app.fetch,
  // Daily reminders (certification/document expirations, etc.). See wrangler.toml [triggers].
  scheduled: async (event, env, ctx) => {
    ctx.waitUntil(event.cron === '*/30 * * * *' ? runFrequentJobs(env) : runScheduledJobs(env));
  },
} satisfies ExportedHandler<Env>;
