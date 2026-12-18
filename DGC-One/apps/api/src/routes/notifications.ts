import { Hono } from 'hono';
import type { AppEnv } from '../env';
import { z } from 'zod';
import { DEFAULT_PREFS, IMPORTANT_TYPES, channelProblem, deliveryConfig, toE164 } from '../lib/delivery';
import { HttpError, nowIso } from '../lib/util';
import { body } from '../lib/validate';

export const notificationRoutes = new Hono<AppEnv>();

notificationRoutes.get('/', async (c) => {
  const user = c.get('user');
  const [items, unread] = await c.env.DB.batch([
    c.env.DB.prepare(
      'SELECT id, type, title, body, link, read_at, created_at FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 50',
    ).bind(user.id),
    c.env.DB.prepare('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL').bind(user.id),
  ]);
  return c.json({ items: items.results, unread: (unread.results[0] as { n: number }).n });
});

notificationRoutes.post('/read', async (c) => {
  const user = c.get('user');
  const raw = (await c.req.json().catch(() => ({}))) as { ids?: unknown };
  const ids = Array.isArray(raw.ids) ? raw.ids.filter((x): x is string => typeof x === 'string').slice(0, 100) : null;
  if (ids && ids.length) {
    await c.env.DB.prepare(
      `UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL AND id IN (${ids.map(() => '?').join(',')})`,
    )
      .bind(nowIso(), user.id, ...ids)
      .run();
  } else {
    await c.env.DB.prepare('UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL').bind(nowIso(), user.id).run();
  }
  return c.json({ ok: true });
});

// ---- Email / text alert preferences ---------------------------------------------------------

const modeSchema = z.enum(['off', 'important', 'all']);

notificationRoutes.get('/prefs', async (c) => {
  const user = c.get('user');
  const [prefs, u, cfg] = await Promise.all([
    c.env.DB.prepare('SELECT email_mode, sms_mode, sms_number FROM notification_prefs WHERE user_id = ?').bind(user.id).first<{ email_mode: string; sms_mode: string; sms_number: string | null }>(),
    c.env.DB.prepare('SELECT email, phone, mobile FROM users WHERE id = ?').bind(user.id).first<{ email: string; phone: string | null; mobile: string | null }>(),
    deliveryConfig(c.env),
  ]);
  const smsNumber = prefs?.sms_number ?? null;
  return c.json({
    emailMode: prefs?.email_mode ?? DEFAULT_PREFS.email_mode,
    smsMode: prefs?.sms_mode ?? DEFAULT_PREFS.sms_mode,
    smsNumber,
    email: u?.email ?? user.email,
    mobile: u?.mobile ?? null,
    textTo: toE164(smsNumber ?? u?.mobile ?? null),
    importantTypes: [...IMPORTANT_TYPES].filter((t) => t !== 'delivery.test'),
    available: { email: channelProblem(c.env, cfg, 'email') === null, sms: channelProblem(c.env, cfg, 'sms') === null },
  });
});

notificationRoutes.put('/prefs', async (c) => {
  const user = c.get('user');
  const input = await body(
    c,
    z.object({
      emailMode: modeSchema,
      smsMode: modeSchema,
      smsNumber: z.string().trim().max(30).nullable().optional(),
    }),
  );
  const raw = input.smsNumber ? input.smsNumber : null;
  if (raw && !toE164(raw)) throw new HttpError(400, 'Enter a mobile number like 413-555-0123 or +1 413 555 0123.', 'validation');
  if (input.smsMode !== 'off') {
    const u = await c.env.DB.prepare('SELECT mobile FROM users WHERE id = ?').bind(user.id).first<{ mobile: string | null }>();
    if (!toE164(raw ?? u?.mobile ?? null)) throw new HttpError(400, 'Add a mobile number to get text alerts.', 'validation');
  }
  await c.env.DB.prepare(
    `INSERT INTO notification_prefs (user_id, email_mode, sms_mode, sms_number, updated_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET email_mode = excluded.email_mode, sms_mode = excluded.sms_mode, sms_number = excluded.sms_number, updated_at = excluded.updated_at`,
  )
    .bind(user.id, input.emailMode, input.smsMode, raw, nowIso())
    .run();
  return c.json({ ok: true, textTo: toE164(raw) });
});
