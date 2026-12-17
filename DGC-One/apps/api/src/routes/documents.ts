import { Hono } from 'hono';
import type { AppEnv, AuthUser, Env } from '../env';
import { auditStmt, notifyStmt } from '../lib/audit';
import { has, projectAccess, visibleProjectsClause, type ProjectAccess } from '../lib/authz';
import { registerFileChecker, type FileRow } from '../lib/files';
import { HttpError, clampInt, clientIp, newId, nowIso } from '../lib/util';
import { body, dateStr, optText, z } from '../lib/validate';

export const DOC_CATEGORIES = [
  'contract',
  'permit',
  'blueprint',
  'insurance',
  'safety',
  'specification',
  'invoice',
  'purchase_order',
  'employee',
  'equipment',
  'submittal',
  'rfi',
  'change_order',
  'meeting_notes',
  'correspondence',
  'general',
] as const;
type Visibility = 'project' | 'managers' | 'accounting' | 'hr';

/**
 * Visibility levels narrow access beyond project membership:
 *  project    — anyone who can view documents on the project
 *  managers   — users who can manage or approve documents
 *  accounting — users who can view budgets / financials
 *  hr         — users who can view restricted employee information
 */
function canSeeVisibility(perms: Set<string>, v: Visibility): boolean {
  if (v === 'project') return true;
  if (v === 'managers') return perms.has('documents.manage') || perms.has('documents.approve');
  if (v === 'accounting') return perms.has('projects.view_budget');
  if (v === 'hr') return perms.has('employees.view_sensitive');
  return false;
}

interface DocRow {
  id: string;
  project_id: string | null;
  folder_id: string | null;
  title: string;
  visibility: Visibility;
  status: string;
  current_version_id: string | null;
  created_by: string | null;
  deleted_at: string | null;
}

/** Resolve permissions for a document's scope: a project, or the company library. */
async function scopePerms(db: D1Database, user: AuthUser, projectId: string | null): Promise<Set<string>> {
  if (projectId) return (await projectAccess(db, user, projectId)).permissions;
  if (user.isSubcontractor) throw new HttpError(404, 'Not found.', 'not_found');
  return user.permissions;
}

async function loadDoc(db: D1Database, user: AuthUser, id: string): Promise<{ doc: DocRow; perms: Set<string> }> {
  const doc = await db.prepare('SELECT * FROM documents WHERE id = ? AND deleted_at IS NULL').bind(id).first<DocRow>();
  if (!doc) throw new HttpError(404, 'Document not found.', 'not_found');
  const perms = await scopePerms(db, user, doc.project_id);
  if (!perms.has('documents.view') || !canSeeVisibility(perms, doc.visibility)) throw new HttpError(404, 'Document not found.', 'not_found');
  return { doc, perms };
}

// Files that belong to document versions follow document visibility.
registerFileChecker('document', async (env: Env, user: AuthUser, f: FileRow) => {
  const row = await env.DB.prepare(
    'SELECT d.id FROM document_versions v JOIN documents d ON d.id = v.document_id WHERE v.file_id = ? AND d.deleted_at IS NULL',
  )
    .bind(f.id)
    .first<{ id: string }>();
  if (!row) return undefined;
  try {
    await loadDoc(env.DB, user, row.id);
    return true;
  } catch {
    return false;
  }
});

export const documentRoutes = new Hono<AppEnv>();

documentRoutes.get('/', async (c) => {
  const user = c.get('user');
  const projectId = c.req.query('projectId') || null;
  const folderId = c.req.query('folderId') || null;
  const q = (c.req.query('q') ?? '').trim().slice(0, 100);
  const category = c.req.query('category') || null;
  const expiring = c.req.query('expiring') === '1';
  const page = clampInt(c.req.query('page'), 1, 10000, 1);
  const pageSize = clampInt(c.req.query('pageSize'), 1, 200, 100);

  const where: string[] = ['d.deleted_at IS NULL'];
  const binds: unknown[] = [];
  let perms: Set<string>;
  if (c.req.query('scope') === 'all') {
    // Cross-project search: every project the user can see plus the company library.
    const vis = visibleProjectsClause(user);
    perms = user.permissions;
    if (!perms.has('documents.view')) throw new HttpError(403, 'You do not have permission to view documents.');
    where.push(`(d.project_id IN (SELECT p.id FROM projects p WHERE ${vis.sql})${user.isSubcontractor ? '' : ' OR d.project_id IS NULL'})`);
    binds.push(...vis.binds);
  } else {
    perms = await scopePerms(c.env.DB, user, projectId);
    if (!perms.has('documents.view')) throw new HttpError(403, 'You do not have permission to view documents.');
    where.push(projectId ? 'd.project_id = ?' : 'd.project_id IS NULL');
    if (projectId) binds.push(projectId);
    if (!q && !expiring && !c.req.query('status')) {
      where.push(folderId ? 'd.folder_id = ?' : 'd.folder_id IS NULL');
      if (folderId) binds.push(folderId);
    }
  }
  const allowedVis = (['project', 'managers', 'accounting', 'hr'] as Visibility[]).filter((v) => canSeeVisibility(perms, v));
  where.push(`d.visibility IN (${allowedVis.map(() => '?').join(',')})`);
  binds.push(...allowedVis);
  if (q) {
    where.push('(d.title LIKE ? OR d.description LIKE ? OR f.original_name LIKE ?)');
    binds.push(`%${q}%`, `%${q}%`, `%${q}%`);
  }
  if (category) {
    where.push('d.category = ?');
    binds.push(category);
  }
  if (expiring) {
    where.push("d.expires_on IS NOT NULL AND d.expires_on <= date('now', '+60 days')");
  }
  const status = c.req.query('status');
  if (status && ['draft', 'pending_approval', 'approved', 'rejected'].includes(status)) {
    where.push('d.status = ?');
    binds.push(status);
  }

  const sql = `FROM documents d
      LEFT JOIN document_versions v ON v.id = d.current_version_id
      LEFT JOIN files f ON f.id = v.file_id
      LEFT JOIN users u ON u.id = v.uploaded_by
      LEFT JOIN projects p2 ON p2.id = d.project_id
     WHERE ${where.join(' AND ')}`;
  const [rows, total] = await c.env.DB.batch([
    c.env.DB.prepare(
      `SELECT d.id, d.project_id, p2.name AS project_name, d.folder_id, d.title, d.description, d.category, d.visibility, d.status, d.expires_on,
              d.updated_at, v.version_number, v.created_at AS version_created_at, u.name AS uploaded_by_name,
              f.id AS file_id, f.original_name, f.extension, f.size_bytes, f.content_type, f.scan_status
         ${sql} ORDER BY ${expiring ? 'd.expires_on' : 'd.title COLLATE NOCASE'} LIMIT ? OFFSET ?`,
    ).bind(...binds, pageSize, (page - 1) * pageSize),
    c.env.DB.prepare(`SELECT COUNT(*) AS n ${sql}`).bind(...binds),
  ]);
  let folders: unknown[] = [];
  if (c.req.query('scope') !== 'all' && !q && !expiring && !status) {
    const fr = await c.env.DB.prepare(
      `SELECT id, name, parent_id, (SELECT COUNT(*) FROM documents x WHERE x.folder_id = df.id AND x.deleted_at IS NULL) AS doc_count
         FROM document_folders df WHERE ${projectId ? 'project_id = ?' : 'project_id IS NULL'} AND ${folderId ? 'parent_id = ?' : 'parent_id IS NULL'}
        ORDER BY name COLLATE NOCASE`,
    )
      .bind(...[projectId, folderId].filter((x) => x !== null))
      .all();
    folders = fr.results;
  }
  let breadcrumbs: { id: string; name: string }[] = [];
  if (folderId) {
    let cur: string | null = folderId;
    for (let i = 0; cur && i < 20; i++) {
      const fo: { id: string; name: string; parent_id: string | null } | null = await c.env.DB.prepare('SELECT id, name, parent_id FROM document_folders WHERE id = ?').bind(cur).first();
      if (!fo) break;
      breadcrumbs.unshift({ id: fo.id, name: fo.name });
      cur = fo.parent_id;
    }
  }
  return c.json({
    items: rows.results,
    total: (total.results[0] as { n: number }).n,
    folders,
    breadcrumbs,
    permissions: {
      upload: perms.has('documents.upload'),
      manage: perms.has('documents.manage'),
      approve: perms.has('documents.approve'),
      visibilities: allowedVis,
    },
  });
});

documentRoutes.post('/folders', async (c) => {
  const user = c.get('user');
  const input = await body(c, z.object({ name: z.string().min(1).max(120), projectId: z.string().max(64).nullable().optional(), parentId: z.string().max(64).nullable().optional() }));
  const perms = await scopePerms(c.env.DB, user, input.projectId ?? null);
  if (!perms.has('documents.upload') && !perms.has('documents.manage')) throw new HttpError(403, 'You do not have permission to create folders.');
  if (input.parentId) {
    const parent = await c.env.DB.prepare('SELECT project_id FROM document_folders WHERE id = ?').bind(input.parentId).first<{ project_id: string | null }>();
    if (!parent || parent.project_id !== (input.projectId ?? null)) throw new HttpError(400, 'Parent folder not found in this library.');
  }
  const id = newId('fld');
  await c.env.DB.prepare('INSERT INTO document_folders (id, project_id, parent_id, name, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(id, input.projectId ?? null, input.parentId ?? null, input.name.trim(), user.id, nowIso())
    .run();
  return c.json({ id }, 201);
});

documentRoutes.patch('/folders/:id', async (c) => {
  const user = c.get('user');
  const f = await c.env.DB.prepare('SELECT project_id FROM document_folders WHERE id = ?').bind(c.req.param('id')).first<{ project_id: string | null }>();
  if (!f) throw new HttpError(404, 'Folder not found.');
  const perms = await scopePerms(c.env.DB, user, f.project_id);
  if (!perms.has('documents.manage')) throw new HttpError(403, 'You do not have permission to rename folders.');
  const { name } = await body(c, z.object({ name: z.string().min(1).max(120) }));
  await c.env.DB.prepare('UPDATE document_folders SET name = ? WHERE id = ?').bind(name.trim(), c.req.param('id')).run();
  return c.json({ ok: true });
});

documentRoutes.delete('/folders/:id', async (c) => {
  const user = c.get('user');
  const id = c.req.param('id');
  const f = await c.env.DB.prepare('SELECT project_id, name FROM document_folders WHERE id = ?').bind(id).first<{ project_id: string | null; name: string }>();
  if (!f) throw new HttpError(404, 'Folder not found.');
  const perms = await scopePerms(c.env.DB, user, f.project_id);
  if (!perms.has('documents.manage')) throw new HttpError(403, 'You do not have permission to delete folders.');
  const used = await c.env.DB.prepare(
    'SELECT (SELECT COUNT(*) FROM documents WHERE folder_id = ? AND deleted_at IS NULL) + (SELECT COUNT(*) FROM document_folders WHERE parent_id = ?) AS n',
  )
    .bind(id, id)
    .first<{ n: number }>();
  if (used && used.n > 0) throw new HttpError(409, 'Only empty folders can be deleted. Move or delete the contents first.');
  await c.env.DB.prepare('DELETE FROM document_folders WHERE id = ?').bind(id).run();
  return c.json({ ok: true });
});

const docInput = z.object({
  projectId: z.string().max(64).nullable().optional(),
  folderId: z.string().max(64).nullable().optional(),
  title: z.string().min(1).max(300),
  description: optText(5000),
  category: z.enum(DOC_CATEGORIES).default('general'),
  visibility: z.enum(['project', 'managers', 'accounting', 'hr']).default('project'),
  expiresOn: dateStr.nullable().optional(),
  fileId: z.string().max(64),
  notes: optText(2000),
  requestApproval: z.boolean().optional(),
  referenceType: z.enum(['subcontractor', 'equipment', 'user']).nullable().optional(),
  referenceId: z.string().max(64).nullable().optional(),
});

async function checkFileForVersion(db: D1Database, userId: string, fileId: string, projectId: string | null) {
  const f = await db.prepare('SELECT id, uploaded_by, status, purpose, project_id FROM files WHERE id = ?').bind(fileId).first<FileRow>();
  if (!f || f.uploaded_by !== userId || f.status !== 'ready' || f.purpose !== 'document') throw new HttpError(400, 'Upload the file first.');
  if ((f.project_id ?? null) !== (projectId ?? null)) throw new HttpError(400, 'File belongs to a different project.');
  const used = await db.prepare('SELECT 1 FROM document_versions WHERE file_id = ?').bind(fileId).first();
  if (used) throw new HttpError(400, 'That file is already attached to a document.');
}

async function approverIds(db: D1Database, projectId: string | null, excludeId: string): Promise<string[]> {
  const rows = projectId
    ? await db
        .prepare(
          `SELECT DISTINCT u.id FROM users u
             LEFT JOIN project_members m ON m.user_id = u.id AND m.project_id = ?
            WHERE u.status = 'active' AND u.id != ? AND (m.project_role = 'project_manager'
              OR u.role_id IN (SELECT role_id FROM role_permissions WHERE permission = 'documents.approve') AND m.user_id IS NOT NULL)`,
        )
        .bind(projectId, excludeId)
        .all<{ id: string }>()
    : await db
        .prepare(
          `SELECT u.id FROM users u WHERE u.status = 'active' AND u.id != ? AND u.role_id IN (SELECT role_id FROM role_permissions WHERE permission = 'documents.approve') LIMIT 20`,
        )
        .bind(excludeId)
        .all<{ id: string }>();
  return rows.results.map((r) => r.id);
}

documentRoutes.post('/', async (c) => {
  const user = c.get('user');
  const input = await body(c, docInput);
  const projectId = input.projectId ?? null;
  const perms = await scopePerms(c.env.DB, user, projectId);
  if (!perms.has('documents.upload')) throw new HttpError(403, 'You do not have permission to upload documents.');
  if (!canSeeVisibility(perms, input.visibility)) throw new HttpError(403, 'You cannot create documents with that visibility.');
  await checkFileForVersion(c.env.DB, user.id, input.fileId, projectId);
  const db = c.env.DB;
  const id = newId('doc');
  const vid = newId('dvr');
  const now = nowIso();
  const stmts = [
    db
      .prepare(
        `INSERT INTO documents (id, project_id, folder_id, title, description, category, visibility, status, current_version_id, expires_on, reference_type, reference_id, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        id,
        projectId,
        input.folderId ?? null,
        input.title,
        input.description ?? null,
        input.category,
        input.visibility,
        input.requestApproval ? 'pending_approval' : 'draft',
        vid,
        input.expiresOn ?? null,
        input.referenceType ?? null,
        input.referenceId ?? null,
        user.id,
        now,
        now,
      ),
    db
      .prepare('INSERT INTO document_versions (id, document_id, version_number, file_id, notes, uploaded_by, created_at) VALUES (?, ?, 1, ?, ?, ?, ?)')
      .bind(vid, id, input.fileId, input.notes ?? null, user.id, now),
    auditStmt(db, {
      actorId: user.id,
      action: 'document.create',
      entityType: 'document',
      entityId: id,
      projectId,
      summary: `${user.name} uploaded document "${input.title}"`,
      ip: clientIp(c.req.raw),
    }),
  ];
  if (input.requestApproval) {
    stmts.push(
      db.prepare('INSERT INTO document_approvals (id, document_id, version_id, requested_by, requested_at) VALUES (?, ?, ?, ?, ?)').bind(newId('dap'), id, vid, user.id, now),
    );
    for (const a of await approverIds(db, projectId, user.id)) {
      stmts.push(notifyStmt(db, a, { type: 'document.approval', title: `Approval requested: ${input.title}`, body: `${user.name} requested approval.`, link: `/documents/${id}` }));
    }
  }
  await db.batch(stmts);
  return c.json({ id }, 201);
});

documentRoutes.get('/:id', async (c) => {
  const user = c.get('user');
  const { doc, perms } = await loadDoc(c.env.DB, user, c.req.param('id'));
  const db = c.env.DB;
  const [full, versions, approvals, history] = await db.batch([
    db.prepare(
      `SELECT d.*, p.name AS project_name, u.name AS created_by_name, fo.name AS folder_name
         FROM documents d LEFT JOIN projects p ON p.id = d.project_id LEFT JOIN users u ON u.id = d.created_by LEFT JOIN document_folders fo ON fo.id = d.folder_id
        WHERE d.id = ?`,
    ).bind(doc.id),
    db.prepare(
      `SELECT v.id, v.version_number, v.notes, v.created_at, u.name AS uploaded_by_name, f.id AS file_id, f.original_name, f.extension, f.size_bytes, f.content_type, f.scan_status
         FROM document_versions v JOIN files f ON f.id = v.file_id LEFT JOIN users u ON u.id = v.uploaded_by
        WHERE v.document_id = ? ORDER BY v.version_number DESC`,
    ).bind(doc.id),
    db.prepare(
      `SELECT a.id, a.status, a.comment, a.requested_at, a.decided_at, v.version_number, r.name AS requested_by_name, d.name AS decided_by_name
         FROM document_approvals a JOIN document_versions v ON v.id = a.version_id
         LEFT JOIN users r ON r.id = a.requested_by LEFT JOIN users d ON d.id = a.decided_by
        WHERE a.document_id = ? ORDER BY a.requested_at DESC`,
    ).bind(doc.id),
    db.prepare(
      `SELECT a.summary, a.created_at FROM audit_log a WHERE a.entity_type = 'document' AND a.entity_id = ? ORDER BY a.created_at DESC LIMIT 50`,
    ).bind(doc.id),
  ]);
  const downloads = await db
    .prepare(
      `SELECT l.action, l.created_at, u.name AS user_name FROM file_access_log l LEFT JOIN users u ON u.id = l.user_id
        WHERE l.file_id IN (SELECT file_id FROM document_versions WHERE document_id = ?) ORDER BY l.created_at DESC LIMIT 50`,
    )
    .bind(doc.id)
    .all();
  return c.json({
    document: full.results[0],
    versions: versions.results,
    approvals: approvals.results,
    history: history.results,
    accessLog: perms.has('documents.manage') ? downloads.results : [],
    permissions: { upload: perms.has('documents.upload'), manage: perms.has('documents.manage'), approve: perms.has('documents.approve') },
  });
});

documentRoutes.post('/:id/versions', async (c) => {
  const user = c.get('user');
  const { doc, perms } = await loadDoc(c.env.DB, user, c.req.param('id'));
  if (!perms.has('documents.upload')) throw new HttpError(403, 'You do not have permission to upload new versions.');
  const input = await body(c, z.object({ fileId: z.string().max(64), notes: optText(2000), requestApproval: z.boolean().optional() }));
  await checkFileForVersion(c.env.DB, user.id, input.fileId, doc.project_id);
  const db = c.env.DB;
  const max = await db.prepare('SELECT COALESCE(MAX(version_number), 0) AS n FROM document_versions WHERE document_id = ?').bind(doc.id).first<{ n: number }>();
  const n = (max?.n ?? 0) + 1;
  const vid = newId('dvr');
  const now = nowIso();
  const stmts = [
    db.prepare('INSERT INTO document_versions (id, document_id, version_number, file_id, notes, uploaded_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(vid, doc.id, n, input.fileId, input.notes ?? null, user.id, now),
    // A new version supersedes any approval: it must be approved again.
    db.prepare('UPDATE documents SET current_version_id = ?, status = ?, updated_at = ? WHERE id = ?').bind(vid, input.requestApproval ? 'pending_approval' : 'draft', now, doc.id),
    auditStmt(db, {
      actorId: user.id,
      action: 'document.version',
      entityType: 'document',
      entityId: doc.id,
      projectId: doc.project_id,
      summary: `${user.name} uploaded version ${n} of "${doc.title}"`,
      ip: clientIp(c.req.raw),
    }),
  ];
  if (input.requestApproval) {
    stmts.push(db.prepare('INSERT INTO document_approvals (id, document_id, version_id, requested_by, requested_at) VALUES (?, ?, ?, ?, ?)').bind(newId('dap'), doc.id, vid, user.id, now));
    for (const a of await approverIds(db, doc.project_id, user.id)) {
      stmts.push(notifyStmt(db, a, { type: 'document.approval', title: `Approval requested: ${doc.title} (v${n})`, body: `${user.name} requested approval.`, link: `/documents/${doc.id}` }));
    }
  }
  await db.batch(stmts);
  return c.json({ id: vid, version: n }, 201);
});

documentRoutes.patch('/:id', async (c) => {
  const user = c.get('user');
  const { doc, perms } = await loadDoc(c.env.DB, user, c.req.param('id'));
  const isOwner = doc.created_by === user.id;
  if (!perms.has('documents.manage') && !(isOwner && perms.has('documents.upload'))) throw new HttpError(403, 'You do not have permission to edit this document.');
  const input = await body(
    c,
    z.object({
      title: z.string().min(1).max(300).optional(),
      description: optText(5000),
      category: z.enum(DOC_CATEGORIES).optional(),
      visibility: z.enum(['project', 'managers', 'accounting', 'hr']).optional(),
      folderId: z.string().max(64).nullable().optional(),
      expiresOn: dateStr.nullable().optional(),
    }),
  );
  if (input.visibility && !canSeeVisibility(perms, input.visibility)) throw new HttpError(403, 'You cannot set that visibility.');
  if (input.folderId) {
    const f = await c.env.DB.prepare('SELECT project_id FROM document_folders WHERE id = ?').bind(input.folderId).first<{ project_id: string | null }>();
    if (!f || f.project_id !== doc.project_id) throw new HttpError(400, 'Folder not found in this library.');
  }
  const map: Record<string, string> = { title: 'title', description: 'description', category: 'category', visibility: 'visibility', folderId: 'folder_id', expiresOn: 'expires_on' };
  const sets: string[] = [];
  const binds: unknown[] = [];
  for (const [k, col] of Object.entries(map)) {
    if (k in input) {
      sets.push(`${col} = ?`);
      binds.push((input as Record<string, unknown>)[k] ?? null);
    }
  }
  if (!sets.length) return c.json({ ok: true });
  await c.env.DB.batch([
    c.env.DB.prepare(`UPDATE documents SET ${sets.join(', ')}, updated_at = ? WHERE id = ?`).bind(...binds, nowIso(), doc.id),
    auditStmt(c.env.DB, {
      actorId: user.id,
      action: 'document.update',
      entityType: 'document',
      entityId: doc.id,
      projectId: doc.project_id,
      summary: `${user.name} updated document "${input.title ?? doc.title}"`,
      details: input,
      ip: clientIp(c.req.raw),
    }),
  ]);
  return c.json({ ok: true });
});

documentRoutes.post('/:id/request-approval', async (c) => {
  const user = c.get('user');
  const { doc, perms } = await loadDoc(c.env.DB, user, c.req.param('id'));
  if (!perms.has('documents.upload')) throw new HttpError(403, 'You do not have permission.');
  if (doc.status === 'pending_approval') throw new HttpError(409, 'Approval is already pending.');
  const db = c.env.DB;
  const stmts = [
    db.prepare("UPDATE documents SET status = 'pending_approval', updated_at = ? WHERE id = ?").bind(nowIso(), doc.id),
    db.prepare('INSERT INTO document_approvals (id, document_id, version_id, requested_by, requested_at) VALUES (?, ?, ?, ?, ?)').bind(newId('dap'), doc.id, doc.current_version_id, user.id, nowIso()),
    auditStmt(db, { actorId: user.id, action: 'document.request_approval', entityType: 'document', entityId: doc.id, projectId: doc.project_id, summary: `${user.name} requested approval of "${doc.title}"` }),
  ];
  for (const a of await approverIds(db, doc.project_id, user.id)) {
    stmts.push(notifyStmt(db, a, { type: 'document.approval', title: `Approval requested: ${doc.title}`, body: `${user.name} requested approval.`, link: `/documents/${doc.id}` }));
  }
  await db.batch(stmts);
  return c.json({ ok: true });
});

documentRoutes.post('/:id/decision', async (c) => {
  const user = c.get('user');
  const { doc, perms } = await loadDoc(c.env.DB, user, c.req.param('id'));
  if (!perms.has('documents.approve')) throw new HttpError(403, 'You do not have permission to approve documents.');
  const { decision, comment } = await body(c, z.object({ decision: z.enum(['approved', 'rejected']), comment: optText(2000) }));
  if (decision === 'rejected' && !comment) throw new HttpError(400, 'Please explain why the document is rejected.');
  const pending = await c.env.DB.prepare("SELECT id, requested_by FROM document_approvals WHERE document_id = ? AND status = 'pending' ORDER BY requested_at DESC LIMIT 1")
    .bind(doc.id)
    .first<{ id: string; requested_by: string | null }>();
  if (!pending) throw new HttpError(409, 'There is no pending approval request for this document.');
  const db = c.env.DB;
  const stmts = [
    db.prepare('UPDATE document_approvals SET status = ?, decided_by = ?, decided_at = ?, comment = ? WHERE id = ?').bind(decision, user.id, nowIso(), comment ?? null, pending.id),
    db.prepare('UPDATE documents SET status = ?, updated_at = ? WHERE id = ?').bind(decision, nowIso(), doc.id),
    auditStmt(db, {
      actorId: user.id,
      action: `document.${decision === 'approved' ? 'approve' : 'reject'}`,
      entityType: 'document',
      entityId: doc.id,
      projectId: doc.project_id,
      summary: `${user.name} ${decision} "${doc.title}"`,
      details: { comment },
      ip: clientIp(c.req.raw),
    }),
  ];
  if (pending.requested_by && pending.requested_by !== user.id) {
    stmts.push(
      notifyStmt(db, pending.requested_by, {
        type: 'document.decision',
        title: `${doc.title} was ${decision}`,
        body: comment ?? undefined,
        link: `/documents/${doc.id}`,
      }),
    );
  }
  await db.batch(stmts);
  return c.json({ ok: true });
});

documentRoutes.delete('/:id', async (c) => {
  const user = c.get('user');
  const { doc, perms } = await loadDoc(c.env.DB, user, c.req.param('id'));
  if (!perms.has('documents.manage')) throw new HttpError(403, 'You do not have permission to delete documents.');
  // Soft delete: files and versions are retained for audit and recovery.
  await c.env.DB.batch([
    c.env.DB.prepare('UPDATE documents SET deleted_at = ? WHERE id = ?').bind(nowIso(), doc.id),
    auditStmt(c.env.DB, { actorId: user.id, action: 'document.delete', entityType: 'document', entityId: doc.id, projectId: doc.project_id, summary: `${user.name} deleted document "${doc.title}"`, ip: clientIp(c.req.raw) }),
  ]);
  return c.json({ ok: true });
});

/** Pending approvals visible to the current user (dashboard). */
export async function pendingDocumentApprovals(db: D1Database, user: AuthUser): Promise<number> {
  if (!has(user, 'documents.approve')) {
    const pm = await db.prepare("SELECT COUNT(*) AS n FROM documents d JOIN project_members m ON m.project_id = d.project_id AND m.user_id = ? AND m.project_role = 'project_manager' WHERE d.status = 'pending_approval' AND d.deleted_at IS NULL").bind(user.id).first<{ n: number }>();
    return pm?.n ?? 0;
  }
  const vis = visibleProjectsClause(user);
  const r = await db
    .prepare(
      `SELECT COUNT(*) AS n FROM documents d WHERE d.status = 'pending_approval' AND d.deleted_at IS NULL
         AND (d.project_id IS NULL OR d.project_id IN (SELECT p.id FROM projects p WHERE ${vis.sql}))`,
    )
    .bind(...vis.binds)
    .first<{ n: number }>();
  return r?.n ?? 0;
}

export type { ProjectAccess };
