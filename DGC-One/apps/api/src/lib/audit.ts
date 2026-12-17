import { newId, nowIso } from './util';

export interface AuditEntry {
  actorId: string | null;
  action: string;
  entityType: string;
  entityId?: string | null;
  projectId?: string | null;
  summary: string;
  details?: unknown;
  ip?: string | null;
}

export function auditStmt(db: D1Database, e: AuditEntry): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO audit_log (id, actor_id, action, entity_type, entity_id, project_id, summary, details, ip, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      newId('aud'),
      e.actorId,
      e.action,
      e.entityType,
      e.entityId ?? null,
      e.projectId ?? null,
      e.summary.slice(0, 500),
      e.details === undefined ? null : JSON.stringify(e.details),
      e.ip ?? null,
      nowIso(),
    );
}

export async function audit(db: D1Database, e: AuditEntry): Promise<void> {
  await auditStmt(db, e).run();
}

export function notifyStmt(
  db: D1Database,
  userId: string,
  n: { type: string; title: string; body?: string; link?: string },
): D1PreparedStatement {
  return db
    .prepare(
      'INSERT INTO notifications (id, user_id, type, title, body, link, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    )
    .bind(newId('ntf'), userId, n.type, n.title.slice(0, 200), n.body?.slice(0, 1000) ?? null, n.link ?? null, nowIso());
}
