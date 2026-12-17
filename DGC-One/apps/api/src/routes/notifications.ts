import { Hono } from 'hono';
import type { AppEnv } from '../env';
import { nowIso } from '../lib/util';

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
