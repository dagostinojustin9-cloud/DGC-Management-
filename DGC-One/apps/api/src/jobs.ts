import { deliverPending } from './lib/delivery';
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
    db.prepare("DELETE FROM notification_outbox WHERE created_at < strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-90 days')"),
  ]);
  await deliverPending(env, 200);
  return { sent };
}

/**
 * Every 30 minutes: people still clocked in after 12 hours get a reminder; after 16 hours their
 * approvers are told too. Time is never clocked out automatically, because a guess would be wrong pay.
 */
export async function runFrequentJobs(env: Env): Promise<{ sent: number }> {
  const db = env.DB;
  let sent = 0;
  const now = Date.now();
  const rows = await db
    .prepare(
      `SELECT t.id, t.user_id, t.clock_in, t.open_reminded_at, u.name, p.name AS project_name FROM time_entries t JOIN users u ON u.id = t.user_id LEFT JOIN projects p ON p.id = t.project_id
        WHERE t.clock_out IS NULL AND t.deleted_at IS NULL AND t.clock_in < ?`,
    )
    .bind(new Date(now - 12 * 3600_000).toISOString())
    .all<{ id: string; user_id: string; clock_in: string; open_reminded_at: string | null; name: string; project_name: string | null }>();
  for (const r of rows.results) {
    const hours = Math.floor((now - Date.parse(r.clock_in)) / 3600_000);
    if (!r.open_reminded_at) {
      await db.batch([
        notifyStmt(db, r.user_id, { type: 'timesheet.still_clocked_in', title: `You have been clocked in for ${hours} hours`, body: 'Clock out now, or fix the time on your timesheet if you forgot.', link: '/timesheets' }),
        db.prepare('UPDATE time_entries SET open_reminded_at = ? WHERE id = ?').bind(nowIso(), r.id),
      ]);
      sent++;
    }
    if (hours >= 16) {
      const key = `open16:${r.id}`;
      const first = await db.prepare('INSERT OR IGNORE INTO reminders_sent (key, created_at) VALUES (?, ?)').bind(key, nowIso()).run();
      if (first.meta.changes) {
        const approvers = await db
          .prepare(
            `SELECT u.id FROM users u WHERE u.status = 'active' AND u.id != ? AND u.role_id IN (SELECT role_id FROM role_permissions WHERE permission = 'timesheets.approve') LIMIT 50`,
          )
          .bind(r.user_id)
          .all<{ id: string }>();
        const stmts = approvers.results.map((a) =>
          notifyStmt(db, a.id, { type: 'timesheet.still_clocked_in', title: `${r.name} has been clocked in for ${hours} hours`, body: r.project_name ? `On ${r.project_name}` : undefined, link: '/timesheets/approvals' }),
        );
        if (stmts.length) await db.batch(stmts);
        sent += stmts.length;
      }
    }
  }
  // Email / text delivery for anything created by scheduled work (or missed by a request).
  await deliverPending(env, 200);
  return { sent };
}
