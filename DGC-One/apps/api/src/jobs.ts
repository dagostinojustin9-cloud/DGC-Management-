import type { Env } from './env';
import { notifyStmt } from './lib/audit';
import { nowIso } from './lib/util';

/**
 * Daily scheduled jobs. Each reminder is recorded in reminders_sent so it is
 * delivered once per threshold, even if the job runs more than once.
 */
export async function runScheduledJobs(env: Env): Promise<{ sent: number }> {
  const db = env.DB;
  let sent = 0;
  const thresholds = [30, 7, 0];

  const managers = (
    await db
      .prepare(
        `SELECT u.id FROM users u WHERE u.status = 'active' AND u.role_id IN (SELECT role_id FROM role_permissions WHERE permission = 'employees.manage')`,
      )
      .all<{ id: string }>()
  ).results.map((r) => r.id);

  async function once(key: string, stmts: D1PreparedStatement[]) {
    const r = await db.prepare('INSERT OR IGNORE INTO reminders_sent (key, created_at) VALUES (?, ?)').bind(key, nowIso()).run();
    if (r.meta.changes && stmts.length) {
      await db.batch(stmts);
      sent += stmts.length;
    }
  }

  // Certifications
  for (const days of thresholds) {
    const rows = await db
      .prepare(
        `SELECT c.id, c.name, c.expires_on, u.id AS user_id, u.name AS user_name FROM certifications c JOIN users u ON u.id = c.user_id
          WHERE u.status = 'active' AND c.expires_on IS NOT NULL AND c.expires_on <= date('now', ?) AND c.expires_on >= date('now', '-1 day')`,
      )
      .bind(`+${days} days`)
      .all<{ id: string; name: string; expires_on: string; user_id: string; user_name: string }>();
    for (const r of rows.results) {
      const title = days === 0 ? `Certification expired: ${r.name}` : `Certification expires ${r.expires_on}: ${r.name}`;
      const recipients = new Set([r.user_id, ...managers]);
      await once(
        `cert:${r.id}:${days}`,
        [...recipients].map((uid) => notifyStmt(db, uid, { type: 'certification.expiring', title, body: r.user_name, link: `/employees/${r.user_id}` })),
      );
    }
  }

  // Documents (permits, insurance certificates, contracts…)
  for (const days of thresholds) {
    const rows = await db
      .prepare(
        `SELECT d.id, d.title, d.expires_on, d.created_by, p.project_manager_id FROM documents d LEFT JOIN projects p ON p.id = d.project_id
          WHERE d.deleted_at IS NULL AND d.expires_on IS NOT NULL AND d.expires_on <= date('now', ?) AND d.expires_on >= date('now', '-1 day')`,
      )
      .bind(`+${days} days`)
      .all<{ id: string; title: string; expires_on: string; created_by: string | null; project_manager_id: string | null }>();
    for (const r of rows.results) {
      const recipients = new Set([r.created_by, r.project_manager_id].filter(Boolean) as string[]);
      const title = days === 0 ? `Document expired: ${r.title}` : `Document expires ${r.expires_on}: ${r.title}`;
      await once(
        `doc:${r.id}:${days}`,
        [...recipients].map((uid) => notifyStmt(db, uid, { type: 'document.expiring', title, link: `/documents/${r.id}` })),
      );
    }
  }

  // Housekeeping: drop expired sessions and stale rate-limit windows.
  await db.batch([
    db.prepare("DELETE FROM sessions WHERE expires_at < date('now', '-30 days')"),
    db.prepare('DELETE FROM rate_limits WHERE window_start < ?').bind(Math.floor(Date.now() / 1000) - 86400),
  ]);
  return { sent };
}
