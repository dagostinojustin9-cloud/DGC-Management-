import { Hono } from 'hono';
import type { AppEnv } from '../env';

/**
 * Lightweight people lookup used by pickers (assignee selectors, @mentions).
 * Returns only names and titles of active accounts; subcontractor users see only
 * people who share a project with them.
 */
export const directoryRoutes = new Hono<AppEnv>();

directoryRoutes.get('/people', async (c) => {
  const user = c.get('user');
  const q = (c.req.query('q') ?? '').trim().slice(0, 100);
  const projectId = c.req.query('projectId');
  const where = ["u.status = 'active'"];
  const binds: unknown[] = [];
  if (q) {
    where.push('(u.name LIKE ? OR u.email LIKE ?)');
    binds.push(`%${q}%`, `%${q}%`);
  }
  if (projectId) {
    where.push('u.id IN (SELECT user_id FROM project_members WHERE project_id = ?)');
    binds.push(projectId);
  }
  if (user.isSubcontractor) {
    where.push(
      'u.id IN (SELECT m2.user_id FROM project_members m1 JOIN project_members m2 ON m2.project_id = m1.project_id WHERE m1.user_id = ?)',
    );
    binds.push(user.id);
  }
  const rows = await c.env.DB.prepare(
    `SELECT u.id, u.name, u.title, r.key AS role_key FROM users u JOIN roles r ON r.id = u.role_id
      WHERE ${where.join(' AND ')} ORDER BY u.name LIMIT 300`,
  )
    .bind(...binds)
    .all();
  return c.json({ items: rows.results });
});
