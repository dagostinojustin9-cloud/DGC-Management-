import { Hono } from 'hono';
import type { AppEnv, AuthUser, Env } from '../env';
import { auditStmt } from '../lib/audit';
import { has, requirePerm } from '../lib/authz';
import { registerFileChecker, serveObject, type FileRow } from '../lib/files';
import { HttpError, clampInt, clientIp, newId, nowIso } from '../lib/util';
import { body, dateStr, optText, z } from '../lib/validate';

export const employeeRoutes = new Hono<AppEnv>();

const canManage = (u: AuthUser) => has(u, 'employees.manage');
const canSensitive = (u: AuthUser) => has(u, 'employees.view_sensitive');

// Certification/training scans are private to the employee and HR-level users.
registerFileChecker('certification', async (env: Env, user: AuthUser, f: FileRow) => {
  if (canManage(user) || canSensitive(user)) return true;
  const own = await env.DB.prepare(
    'SELECT 1 FROM certifications WHERE file_id = ? AND user_id = ? UNION SELECT 1 FROM training_records WHERE file_id = ? AND user_id = ?',
  )
    .bind(f.id, user.id, f.id, user.id)
    .first();
  return !!own;
});

employeeRoutes.get('/', async (c) => {
  const user = c.get('user');
  requirePerm(user, 'employees.view');
  if (user.isSubcontractor) throw new HttpError(403, 'The employee directory is not available to subcontractors.');
  const q = (c.req.query('q') ?? '').trim().slice(0, 100);
  const dept = c.req.query('department') ?? '';
  const projectId = c.req.query('projectId') ?? '';
  const page = clampInt(c.req.query('page'), 1, 1000, 1);
  const pageSize = clampInt(c.req.query('pageSize'), 1, 500, 200);
  const where = ["u.status = 'active'", "r.key != 'subcontractor'"];
  const binds: unknown[] = [];
  if (q) {
    where.push('(u.name LIKE ? OR u.email LIKE ? OR u.title LIKE ? OR u.phone LIKE ?)');
    binds.push(`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`);
  }
  if (dept) {
    where.push('u.department = ?');
    binds.push(dept);
  }
  if (projectId) {
    where.push('u.id IN (SELECT user_id FROM project_members WHERE project_id = ?)');
    binds.push(projectId);
  }
  const [rows, depts, total] = await c.env.DB.batch([
    c.env.DB.prepare(
      `SELECT u.id, u.name, u.email, u.title, u.department, u.phone, u.mobile, u.photo_key, u.employee_number, r.name AS role_name, u.is_demo,
              (SELECT COUNT(*) FROM project_members m JOIN projects p ON p.id = m.project_id WHERE m.user_id = u.id AND p.status IN ('active','planning')) AS active_projects,
              (SELECT MIN(expires_on) FROM certifications cc WHERE cc.user_id = u.id AND cc.expires_on >= date('now')) AS next_cert_expiry,
              (SELECT COUNT(*) FROM certifications cc WHERE cc.user_id = u.id AND cc.expires_on < date('now')) AS expired_certs
         FROM users u JOIN roles r ON r.id = u.role_id
        WHERE ${where.join(' AND ')} ORDER BY u.name LIMIT ? OFFSET ?`,
    ).bind(...binds, pageSize, (page - 1) * pageSize),
    c.env.DB.prepare("SELECT DISTINCT department FROM users WHERE department IS NOT NULL AND department != '' AND status = 'active' ORDER BY department"),
    c.env.DB.prepare(`SELECT COUNT(*) AS n FROM users u JOIN roles r ON r.id = u.role_id WHERE ${where.join(' AND ')}`).bind(...binds),
  ]);
  return c.json({
    items: (rows.results as { id: string; photo_key: string | null }[]).map(({ photo_key, ...r }) => ({ ...r, photo_url: photo_key ? `/api/employees/${r.id}/photo` : null })),
    departments: (depts.results as { department: string }[]).map((d) => d.department),
    total: (total.results[0] as { n: number }).n,
  });
});

employeeRoutes.get('/expiring-certifications', async (c) => {
  const user = c.get('user');
  if (!canManage(user) && !canSensitive(user) && !has(user, 'safety.manage')) throw new HttpError(403, 'You do not have permission.');
  const days = clampInt(c.req.query('days'), 1, 365, 60);
  const rows = await c.env.DB.prepare(
    `SELECT c.id, c.name, c.expires_on, u.id AS user_id, u.name AS user_name, u.title
       FROM certifications c JOIN users u ON u.id = c.user_id
      WHERE u.status = 'active' AND c.expires_on IS NOT NULL AND c.expires_on <= date('now', ?)
      ORDER BY c.expires_on LIMIT 200`,
  )
    .bind(`+${days} days`)
    .all();
  return c.json({ items: rows.results });
});

employeeRoutes.get('/:id', async (c) => {
  const user = c.get('user');
  const id = c.req.param('id');
  const self = id === user.id;
  if (!self) requirePerm(user, 'employees.view');
  if (user.isSubcontractor && !self) throw new HttpError(403, 'Not available.');
  const sensitive = self || canSensitive(user);
  const db = c.env.DB;
  const u = await db
    .prepare(
      `SELECT u.id, u.name, u.email, u.title, u.department, u.phone, u.mobile, u.photo_key, u.employee_number, u.hire_date, u.status, u.is_demo,
              r.name AS role_name, r.key AS role_key,
              u.emergency_contact_name, u.emergency_contact_phone, u.emergency_contact_relation
         FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = ?`,
    )
    .bind(id)
    .first<Record<string, unknown> & { photo_key: string | null; role_key: string }>();
  if (!u || u.role_key === 'subcontractor') throw new HttpError(404, 'Employee not found.');
  if (!sensitive) {
    delete u.emergency_contact_name;
    delete u.emergency_contact_phone;
    delete u.emergency_contact_relation;
  }
  const [projects, certs, training] = await db.batch([
    db.prepare(
      `SELECT p.id, p.name, p.number, p.status, m.project_role FROM project_members m JOIN projects p ON p.id = m.project_id
        WHERE m.user_id = ? AND p.status != 'archived' ORDER BY p.status = 'active' DESC, p.name`,
    ).bind(id),
    db.prepare('SELECT id, name, issuer, number, issued_on, expires_on, file_id FROM certifications WHERE user_id = ? ORDER BY expires_on IS NULL, expires_on').bind(id),
    db.prepare('SELECT id, course, provider, completed_on, hours, notes, file_id FROM training_records WHERE user_id = ? ORDER BY completed_on DESC').bind(id),
  ]);
  if (sensitive && !self) {
    await auditStmt(db, {
      actorId: user.id,
      action: 'employee.view_sensitive',
      entityType: 'user',
      entityId: id,
      summary: `${user.name} viewed restricted information for ${u.name as string}`,
      ip: clientIp(c.req.raw),
    }).run();
  }
  const { photo_key, ...rest } = u;
  return c.json({
    employee: { ...rest, photo_url: photo_key ? `/api/employees/${id}/photo` : null },
    projects: projects.results,
    certifications: certs.results,
    training: training.results,
    permissions: {
      edit: canManage(user),
      editSelf: self,
      viewSensitive: sensitive,
      manageRecords: canManage(user),
    },
  });
});

employeeRoutes.get('/:id/photo', async (c) => {
  const u = await c.env.DB.prepare('SELECT u.photo_key, f.storage_key FROM users u LEFT JOIN files f ON f.id = u.photo_key WHERE u.id = ?')
    .bind(c.req.param('id'))
    .first<{ photo_key: string | null; storage_key: string | null }>();
  if (!u?.storage_key) throw new HttpError(404, 'No photo.');
  return serveObject(c.env, u.storage_key, c.req.raw, { filename: 'photo', contentType: 'image/jpeg', disposition: 'inline', cacheSeconds: 3600 });
});

employeeRoutes.patch('/:id', async (c) => {
  const user = c.get('user');
  const id = c.req.param('id');
  const self = id === user.id;
  const manager = canManage(user);
  if (!self && !manager) throw new HttpError(403, 'You do not have permission to edit this profile.');
  const input = await body(
    c,
    z.object({
      title: optText(120),
      department: optText(120),
      phone: optText(40),
      mobile: optText(40),
      employeeNumber: optText(40),
      hireDate: dateStr.nullable().optional(),
      emergencyContactName: optText(120),
      emergencyContactPhone: optText(40),
      emergencyContactRelation: optText(60),
      photoFileId: z.string().max(64).nullable().optional(),
    }),
  );
  // Employees may update their own phone numbers, photo and emergency contact; HR fields need employees.manage.
  const selfFields = ['phone', 'mobile', 'emergencyContactName', 'emergencyContactPhone', 'emergencyContactRelation', 'photoFileId'];
  if (!manager && Object.keys(input).some((k) => !selfFields.includes(k))) throw new HttpError(403, 'Only managers can change job details.');
  if (input.photoFileId) {
    const f = await c.env.DB.prepare("SELECT uploaded_by, status FROM files WHERE id = ? AND purpose = 'avatar'").bind(input.photoFileId).first<{ uploaded_by: string; status: string }>();
    if (!f || f.status !== 'ready' || f.uploaded_by !== user.id) throw new HttpError(400, 'Upload the photo first.');
  }
  const map: Record<string, string> = {
    title: 'title',
    department: 'department',
    phone: 'phone',
    mobile: 'mobile',
    employeeNumber: 'employee_number',
    hireDate: 'hire_date',
    emergencyContactName: 'emergency_contact_name',
    emergencyContactPhone: 'emergency_contact_phone',
    emergencyContactRelation: 'emergency_contact_relation',
    photoFileId: 'photo_key',
  };
  const sets: string[] = [];
  const binds: unknown[] = [];
  for (const [k, col] of Object.entries(map)) {
    if (k in input) {
      sets.push(`${col} = ?`);
      binds.push((input as Record<string, unknown>)[k] ?? null);
    }
  }
  if (!sets.length) return c.json({ ok: true });
  const target = await c.env.DB.prepare('SELECT name FROM users WHERE id = ?').bind(id).first<{ name: string }>();
  if (!target) throw new HttpError(404, 'Employee not found.');
  await c.env.DB.batch([
    c.env.DB.prepare(`UPDATE users SET ${sets.join(', ')}, updated_at = ? WHERE id = ?`).bind(...binds, nowIso(), id),
    auditStmt(c.env.DB, {
      actorId: user.id,
      action: 'employee.update',
      entityType: 'user',
      entityId: id,
      summary: self ? `${user.name} updated their profile` : `${user.name} updated ${target.name}'s profile`,
      details: Object.keys(input),
      ip: clientIp(c.req.raw),
    }),
  ]);
  return c.json({ ok: true });
});

// ---------------------------------------------------------------- Certifications & training

async function checkRecordFile(db: D1Database, fileId: string | null | undefined, uploaderId: string) {
  if (!fileId) return;
  const f = await db.prepare("SELECT uploaded_by, status FROM files WHERE id = ? AND purpose = 'certification'").bind(fileId).first<{ uploaded_by: string; status: string }>();
  if (!f || f.status !== 'ready' || f.uploaded_by !== uploaderId) throw new HttpError(400, 'Upload the document first.');
}

const certInput = z.object({
  name: z.string().min(1).max(200),
  issuer: optText(200),
  number: optText(100),
  issuedOn: dateStr.nullable().optional(),
  expiresOn: dateStr.nullable().optional(),
  fileId: z.string().max(64).nullable().optional(),
});

employeeRoutes.post('/:id/certifications', async (c) => {
  const user = c.get('user');
  const id = c.req.param('id');
  if (id !== user.id && !canManage(user)) throw new HttpError(403, 'You do not have permission.');
  const input = await body(c, certInput);
  await checkRecordFile(c.env.DB, input.fileId, user.id);
  const cid = newId('crt');
  await c.env.DB.batch([
    c.env.DB.prepare(
      'INSERT INTO certifications (id, user_id, name, issuer, number, issued_on, expires_on, file_id, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).bind(cid, id, input.name, input.issuer ?? null, input.number ?? null, input.issuedOn ?? null, input.expiresOn ?? null, input.fileId ?? null, user.id, nowIso()),
    auditStmt(c.env.DB, { actorId: user.id, action: 'certification.create', entityType: 'user', entityId: id, summary: `${user.name} added certification "${input.name}"` }),
  ]);
  return c.json({ id: cid }, 201);
});

employeeRoutes.patch('/:id/certifications/:cid', async (c) => {
  const user = c.get('user');
  const { id, cid } = c.req.param();
  if (!canManage(user) && id !== user.id) throw new HttpError(403, 'You do not have permission.');
  const input = await body(c, certInput.partial());
  await checkRecordFile(c.env.DB, input.fileId, user.id);
  const map: Record<string, string> = { name: 'name', issuer: 'issuer', number: 'number', issuedOn: 'issued_on', expiresOn: 'expires_on', fileId: 'file_id' };
  const sets: string[] = [];
  const binds: unknown[] = [];
  for (const [k, col] of Object.entries(map)) if (k in input) (sets.push(`${col} = ?`), binds.push((input as Record<string, unknown>)[k] ?? null));
  if (!sets.length) return c.json({ ok: true });
  const r = await c.env.DB.prepare(`UPDATE certifications SET ${sets.join(', ')} WHERE id = ? AND user_id = ?`).bind(...binds, cid, id).run();
  if (!r.meta.changes) throw new HttpError(404, 'Certification not found.');
  return c.json({ ok: true });
});

employeeRoutes.delete('/:id/certifications/:cid', async (c) => {
  const user = c.get('user');
  const { id, cid } = c.req.param();
  if (!canManage(user)) throw new HttpError(403, 'You do not have permission.');
  await c.env.DB.prepare('DELETE FROM certifications WHERE id = ? AND user_id = ?').bind(cid, id).run();
  return c.json({ ok: true });
});

const trainingInput = z.object({
  course: z.string().min(1).max(200),
  provider: optText(200),
  completedOn: dateStr,
  hours: z.number().min(0).max(1000).nullable().optional(),
  notes: optText(2000),
  fileId: z.string().max(64).nullable().optional(),
});

employeeRoutes.post('/:id/training', async (c) => {
  const user = c.get('user');
  const id = c.req.param('id');
  if (!canManage(user) && !has(user, 'safety.manage')) throw new HttpError(403, 'You do not have permission.');
  const input = await body(c, trainingInput);
  await checkRecordFile(c.env.DB, input.fileId, user.id);
  const tid = newId('trn');
  await c.env.DB.batch([
    c.env.DB.prepare(
      'INSERT INTO training_records (id, user_id, course, provider, completed_on, hours, notes, file_id, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).bind(tid, id, input.course, input.provider ?? null, input.completedOn, input.hours ?? null, input.notes ?? null, input.fileId ?? null, user.id, nowIso()),
    auditStmt(c.env.DB, { actorId: user.id, action: 'training.create', entityType: 'user', entityId: id, summary: `${user.name} recorded training "${input.course}"` }),
  ]);
  return c.json({ id: tid }, 201);
});

employeeRoutes.delete('/:id/training/:tid', async (c) => {
  const user = c.get('user');
  const { id, tid } = c.req.param();
  if (!canManage(user) && !has(user, 'safety.manage')) throw new HttpError(403, 'You do not have permission.');
  await c.env.DB.prepare('DELETE FROM training_records WHERE id = ? AND user_id = ?').bind(tid, id).run();
  return c.json({ ok: true });
});
