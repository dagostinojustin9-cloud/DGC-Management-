import { Hono } from 'hono';
import type { AppEnv, AuthUser, Env } from '../env';
import { auditStmt, notifyStmt } from '../lib/audit';
import { projectAccess, requireProjectPerm, visibleProjectsClause, type ProjectAccess } from '../lib/authz';
import { registerFileChecker, type FileRow } from '../lib/files';
import { getSetting } from '../lib/settings';
import { HttpError, addDays, clientIp, localDate, newId, nowIso, parseJson } from '../lib/util';
import { body, dateStr, optText, z } from '../lib/validate';

/**
 * Daily reports: one per project per day.
 *
 *  - daily_reports.view     read reports (subcontractors see approved reports only)
 *  - daily_reports.submit   create and edit drafts, submit them
 *  - daily_reports.approve  approve, reject, or reopen an approved report
 *
 * Drafts are shared by everyone who may submit on the project (the foreman and
 * superintendent often fill in different sections); edits carry a version number,
 * so two people saving at once get a conflict instead of overwriting each other.
 */
export const dailyReportRoutes = new Hono<AppEnv>();

interface ReportRow {
  id: string;
  project_id: string;
  report_date: string;
  status: string;
  created_by: string | null;
  submitted_by: string | null;
  version: number;
}

const canSee = (a: ProjectAccess, user: AuthUser, r: { status: string }) => a.permissions.has('daily_reports.view') && (!user.isSubcontractor || r.status === 'approved');

async function loadReport(env: Env, user: AuthUser, id: string) {
  const r = await env.DB.prepare('SELECT * FROM daily_reports WHERE id = ? AND deleted_at IS NULL').bind(id).first<ReportRow>();
  if (!r) throw new HttpError(404, 'Daily report not found.', 'not_found');
  const access = await projectAccess(env.DB, user, r.project_id);
  if (!canSee(access, user, r)) throw new HttpError(404, 'Daily report not found.', 'not_found');
  return { r, access };
}

// Photos attached to a report follow the report's visibility.
registerFileChecker('attachment', async (env: Env, user: AuthUser, f: FileRow) => {
  const rows = await env.DB.prepare('SELECT r.id, r.project_id, r.status FROM daily_report_photos ph JOIN daily_reports r ON r.id = ph.report_id WHERE ph.file_id = ? AND r.deleted_at IS NULL')
    .bind(f.id)
    .all<{ id: string; project_id: string; status: string }>();
  if (!rows.results.length) return undefined;
  for (const r of rows.results) {
    const access = await projectAccess(env.DB, user, r.project_id).catch(() => null);
    if (access && canSee(access, user, r)) return true;
  }
  return false;
});

const perms = (a: ProjectAccess, user: AuthUser, r: ReportRow) => {
  const editable = ['draft', 'rejected'].includes(r.status);
  return {
    canEdit: editable && a.permissions.has('daily_reports.submit') && !user.isSubcontractor,
    canApprove: r.status === 'submitted' && a.permissions.has('daily_reports.approve') && r.submitted_by !== user.id,
    canReopen: r.status === 'approved' && a.permissions.has('daily_reports.approve'),
    canDelete: r.status === 'draft' && (r.created_by === user.id || a.permissions.has('daily_reports.approve')),
  };
};

async function approvers(env: Env, projectId: string, exclude: string) {
  const rows = await env.DB.prepare(
    `SELECT m.user_id FROM project_members m JOIN users u ON u.id = m.user_id
      WHERE m.project_id = ? AND m.project_role IN ('project_manager','superintendent') AND u.status = 'active' AND m.user_id != ?`,
  )
    .bind(projectId, exclude)
    .all<{ user_id: string }>();
  return rows.results.map((r) => r.user_id);
}

// ---------------------------------------------------------------- List

/** Reports across visible projects, newest first (used by the cross-project page and dashboard link). */
dailyReportRoutes.get('/', async (c) => {
  const user = c.get('user');
  const vis = visibleProjectsClause(user);
  const status = c.req.query('status') ?? '';
  const where = ['r.deleted_at IS NULL', "r.status != 'draft'", vis.sql];
  const binds: unknown[] = [...vis.binds];
  if (['submitted', 'approved', 'rejected'].includes(status)) {
    where.push('r.status = ?');
    binds.push(status);
  }
  if (user.isSubcontractor) where.push("r.status = 'approved'");
  const rows = await c.env.DB.prepare(
    `SELECT r.id, r.project_id, p.name AS project_name, r.report_date, r.status, r.submitted_by, su.name AS submitted_by_name, r.submitted_at
       FROM daily_reports r JOIN projects p ON p.id = r.project_id LEFT JOIN users su ON su.id = r.submitted_by
      WHERE ${where.join(' AND ')} ORDER BY r.report_date DESC LIMIT 300`,
  )
    .bind(...binds)
    .all<{ project_id: string; status: string; submitted_by: string | null }>();
  const access = new Map<string, ProjectAccess | null>();
  const out = [];
  for (const r of rows.results) {
    if (!access.has(r.project_id)) access.set(r.project_id, await projectAccess(c.env.DB, user, r.project_id).catch(() => null));
    const a = access.get(r.project_id);
    if (!a || !a.permissions.has('daily_reports.view')) continue;
    out.push({ ...r, canApprove: r.status === 'submitted' && a.permissions.has('daily_reports.approve') && r.submitted_by !== user.id });
  }
  return c.json({ items: out });
});

dailyReportRoutes.get('/projects/:projectId', async (c) => {
  const user = c.get('user');
  const access = await projectAccess(c.env.DB, user, c.req.param('projectId'));
  requireProjectPerm(access, 'daily_reports.view');
  const tz = await getSetting(c.env.DB, 'company.timezone');
  const today = localDate(tz);
  const from = dateStr.safeParse(c.req.query('from')).data ?? addDays(today, -60);
  const to = dateStr.safeParse(c.req.query('to')).data ?? today;
  const rows = await c.env.DB.prepare(
    `SELECT r.id, r.report_date, r.status, r.work_summary, r.weather, r.is_demo, r.submitted_at, r.approved_at, r.reject_reason,
            cu.name AS created_by_name, su.name AS submitted_by_name, au.name AS approved_by_name,
            (SELECT COALESCE(SUM(workers), 0) FROM daily_report_labor l WHERE l.report_id = r.id) AS workers,
            (SELECT COALESCE(SUM(workers * hours), 0) FROM daily_report_labor l WHERE l.report_id = r.id) AS labor_hours,
            (SELECT COUNT(*) FROM daily_report_photos ph WHERE ph.report_id = r.id) AS photos
       FROM daily_reports r LEFT JOIN users cu ON cu.id = r.created_by LEFT JOIN users su ON su.id = r.submitted_by LEFT JOIN users au ON au.id = r.approved_by
      WHERE r.project_id = ? AND r.deleted_at IS NULL AND r.report_date BETWEEN ? AND ? ${user.isSubcontractor ? "AND r.status = 'approved'" : ''}
      ORDER BY r.report_date DESC LIMIT 400`,
  )
    .bind(access.projectId, from, to)
    .all<{ weather: string | null; work_summary: string | null }>();
  return c.json({
    today,
    items: rows.results.map((r) => ({ ...r, weather: parseJson(r.weather, null), work_summary: r.work_summary?.slice(0, 240) ?? null })),
    canCreate: access.permissions.has('daily_reports.submit') && !user.isSubcontractor,
    canApprove: access.permissions.has('daily_reports.approve'),
  });
});

/** Suggested labor, equipment and subcontractors for a project and day, from the schedule and timesheets. */
dailyReportRoutes.get('/projects/:projectId/prefill', async (c) => {
  const user = c.get('user');
  const access = await projectAccess(c.env.DB, user, c.req.param('projectId'));
  requireProjectPerm(access, 'daily_reports.submit');
  const date = dateStr.parse(c.req.query('date'));
  const db = c.env.DB;
  const [crew, time, equip, subs] = await db.batch([
    db.prepare(
      `SELECT a.user_id, u.name, COALESCE(a.role, u.title) AS trade, a.start_time, a.end_time FROM crew_assignments a JOIN users u ON u.id = a.user_id
        WHERE a.project_id = ? AND a.work_date = ? ORDER BY u.name`,
    ).bind(access.projectId, date),
    db.prepare(
      `SELECT t.user_id, u.name, u.title AS trade, SUM(t.hours) AS hours FROM time_entries t JOIN users u ON u.id = t.user_id
        WHERE t.project_id = ? AND t.work_date = ? AND t.deleted_at IS NULL AND t.hours IS NOT NULL GROUP BY t.user_id ORDER BY u.name`,
    ).bind(access.projectId, date),
    db.prepare(
      `SELECT DISTINCT e.id, e.asset_tag, e.name FROM equipment e
        WHERE e.deleted_at IS NULL AND (e.project_id = ? OR e.id IN (SELECT equipment_id FROM equipment_events WHERE project_id = ? AND substr(created_at, 1, 10) = ?))
        ORDER BY e.asset_tag`,
    ).bind(access.projectId, access.projectId, date),
    db.prepare(
      `SELECT s.id, s.company_name, s.trade FROM project_subcontractors ps JOIN subcontractors s ON s.id = ps.subcontractor_id
        WHERE ps.project_id = ? AND (ps.start_date IS NULL OR ps.start_date <= ?) AND (ps.end_date IS NULL OR ps.end_date >= ?) ORDER BY s.company_name`,
    ).bind(access.projectId, date, date),
  ]);
  const hoursOf = new Map((time.results as { user_id: string; hours: number }[]).map((t) => [t.user_id, t.hours]));
  const shiftHours = (s: string, e: string) => {
    const m = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
    let d = m(e) - m(s);
    if (d <= 0) d += 1440;
    return Math.round((d / 60) * 100) / 100;
  };
  const labor = new Map<string, { userId: string; name: string; trade: string | null; hours: number; source: string }>();
  for (const a of crew.results as { user_id: string; name: string; trade: string | null; start_time: string; end_time: string }[]) {
    labor.set(a.user_id, { userId: a.user_id, name: a.name, trade: a.trade, hours: hoursOf.get(a.user_id) ?? shiftHours(a.start_time, a.end_time), source: hoursOf.has(a.user_id) ? 'timesheet' : 'schedule' });
  }
  for (const t of time.results as { user_id: string; name: string; trade: string | null; hours: number }[]) {
    if (!labor.has(t.user_id)) labor.set(t.user_id, { userId: t.user_id, name: t.name, trade: t.trade, hours: t.hours, source: 'timesheet' });
  }
  return c.json({ labor: [...labor.values()], equipment: equip.results, subcontractors: subs.results });
});

// ---------------------------------------------------------------- Create / read

dailyReportRoutes.post('/projects/:projectId', async (c) => {
  const user = c.get('user');
  const access = await projectAccess(c.env.DB, user, c.req.param('projectId'));
  requireProjectPerm(access, 'daily_reports.submit');
  if (user.isSubcontractor) throw new HttpError(403, 'Subcontractor accounts cannot create daily reports.', 'forbidden');
  const input = await body(c, z.object({ reportDate: dateStr }));
  const today = localDate(await getSetting(c.env.DB, 'company.timezone'));
  if (input.reportDate > today) throw new HttpError(400, 'Reports cannot be created for future dates.', 'validation');
  const existing = await c.env.DB.prepare('SELECT id FROM daily_reports WHERE project_id = ? AND report_date = ? AND deleted_at IS NULL').bind(access.projectId, input.reportDate).first<{ id: string }>();
  if (existing) return c.json({ id: existing.id, existing: true });
  const id = newId('dly');
  const now = nowIso();
  try {
    await c.env.DB.batch([
      c.env.DB.prepare('INSERT INTO daily_reports (id, project_id, report_date, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').bind(id, access.projectId, input.reportDate, user.id, now, now),
      auditStmt(c.env.DB, { actorId: user.id, action: 'daily_report.create', entityType: 'daily_report', entityId: id, projectId: access.projectId, summary: `${user.name} started the daily report for ${input.reportDate}` }),
    ]);
  } catch (e) {
    if (String(e).includes('UNIQUE')) {
      const again = await c.env.DB.prepare('SELECT id FROM daily_reports WHERE project_id = ? AND report_date = ? AND deleted_at IS NULL').bind(access.projectId, input.reportDate).first<{ id: string }>();
      return c.json({ id: again?.id, existing: true });
    }
    throw e;
  }
  return c.json({ id }, 201);
});

dailyReportRoutes.get('/:id', async (c) => {
  const user = c.get('user');
  const { r, access } = await loadReport(c.env, user, c.req.param('id'));
  const db = c.env.DB;
  const [full, labor, equip, photos] = await db.batch([
    db.prepare(
      `SELECT r.*, p.name AS project_name, p.number AS project_number, p.address AS project_address, p.city AS project_city, p.state AS project_state,
              cu.name AS created_by_name, su.name AS submitted_by_name, au.name AS approved_by_name
         FROM daily_reports r JOIN projects p ON p.id = r.project_id LEFT JOIN users cu ON cu.id = r.created_by
         LEFT JOIN users su ON su.id = r.submitted_by LEFT JOIN users au ON au.id = r.approved_by WHERE r.id = ?`,
    ).bind(r.id),
    db.prepare('SELECT id, user_id, subcontractor_id, name, trade, workers, hours, notes FROM daily_report_labor WHERE report_id = ? ORDER BY sort_order').bind(r.id),
    db.prepare('SELECT l.id, l.equipment_id, l.name, l.hours, l.idle, l.notes, e.asset_tag FROM daily_report_equipment l LEFT JOIN equipment e ON e.id = l.equipment_id WHERE l.report_id = ? ORDER BY l.sort_order').bind(r.id),
    db.prepare('SELECT ph.id, ph.file_id, ph.caption, f.original_name, f.extension FROM daily_report_photos ph JOIN files f ON f.id = ph.file_id WHERE ph.report_id = ? ORDER BY ph.sort_order').bind(r.id),
  ]);
  const row = full.results[0] as Record<string, unknown> & { weather: string | null };
  return c.json({
    report: { ...row, weather: parseJson(row.weather, null) },
    labor: labor.results,
    equipment: equip.results,
    photos: photos.results,
    ...perms(access, user, r),
  });
});

// ---------------------------------------------------------------- Save draft

const num = (max: number) => z.number().min(0).max(max);
const saveSchema = z.object({
  version: z.number().int().positive(),
  weather: z
    .object({
      conditions: z.string().max(80).optional(),
      high: z.number().min(-80).max(150).nullable().optional(),
      low: z.number().min(-80).max(150).nullable().optional(),
      precipitation: z.string().max(80).optional(),
      wind: z.string().max(80).optional(),
      impact: z.enum(['none', 'partial', 'lost_day']).optional(),
    })
    .nullable()
    .optional(),
  workSummary: optText(20000),
  delays: optText(10000),
  visitors: optText(5000),
  safetyNotes: optText(10000),
  deliveries: optText(10000),
  labor: z
    .array(
      z.object({
        userId: z.string().max(64).nullable().optional(),
        subcontractorId: z.string().max(64).nullable().optional(),
        name: z.string().trim().min(1).max(200),
        trade: optText(100),
        workers: z.number().int().min(0).max(1000),
        hours: num(24),
        notes: optText(1000),
      }),
    )
    .max(300),
  equipment: z
    .array(z.object({ equipmentId: z.string().max(64).nullable().optional(), name: z.string().trim().min(1).max(200), hours: num(24), idle: z.boolean().optional(), notes: optText(1000) }))
    .max(200),
  photos: z.array(z.object({ fileId: z.string().max(64), caption: optText(500) })).max(100),
});

dailyReportRoutes.put('/:id', async (c) => {
  const user = c.get('user');
  const { r, access } = await loadReport(c.env, user, c.req.param('id'));
  if (!perms(access, user, r).canEdit) {
    throw new HttpError(['draft', 'rejected'].includes(r.status) ? 403 : 409, ['draft', 'rejected'].includes(r.status) ? 'You do not have permission to edit this report.' : 'Submitted and approved reports cannot be edited.', 'locked');
  }
  const input = await body(c, saveSchema);
  if (input.version !== r.version) throw new HttpError(409, 'Someone else saved this report. Reload to see their changes.', 'version_conflict');
  const db = c.env.DB;

  // Referenced people, subcontractors, equipment and photos must be real and appropriate.
  const userIds = [...new Set(input.labor.map((l) => l.userId).filter(Boolean))] as string[];
  const subIds = [...new Set(input.labor.map((l) => l.subcontractorId).filter(Boolean))] as string[];
  const eqIds = [...new Set(input.equipment.map((e) => e.equipmentId).filter(Boolean))] as string[];
  const fileIds = [...new Set(input.photos.map((p) => p.fileId))];
  const ph = (n: number) => Array(Math.max(1, n)).fill('?').join(',');
  const [us, ss, es, fs, existingPhotos] = await db.batch([
    db.prepare(`SELECT id FROM users WHERE id IN (${ph(userIds.length)})`).bind(...(userIds.length ? userIds : [''])),
    db.prepare(`SELECT id FROM subcontractors WHERE id IN (${ph(subIds.length)})`).bind(...(subIds.length ? subIds : [''])),
    db.prepare(`SELECT id FROM equipment WHERE deleted_at IS NULL AND id IN (${ph(eqIds.length)})`).bind(...(eqIds.length ? eqIds : [''])),
    db.prepare(`SELECT id, uploaded_by, status, project_id, extension FROM files WHERE purpose = 'attachment' AND id IN (${ph(fileIds.length)})`).bind(...(fileIds.length ? fileIds : [''])),
    db.prepare('SELECT file_id FROM daily_report_photos WHERE report_id = ?').bind(r.id),
  ]);
  if (us.results.length !== userIds.length) throw new HttpError(400, 'Unknown employee in labor.', 'validation');
  if (ss.results.length !== subIds.length) throw new HttpError(400, 'Unknown subcontractor in labor.', 'validation');
  if (es.results.length !== eqIds.length) throw new HttpError(400, 'Unknown equipment.', 'validation');
  const already = new Set((existingPhotos.results as { file_id: string }[]).map((p) => p.file_id));
  const fmap = new Map((fs.results as { id: string; uploaded_by: string; status: string; project_id: string | null; extension: string }[]).map((f) => [f.id, f]));
  for (const id of fileIds) {
    const f = fmap.get(id);
    const ok = f && f.project_id === r.project_id && f.status === 'ready' && ['jpg', 'jpeg', 'png', 'webp', 'heic'].includes(f.extension) && (already.has(id) || f.uploaded_by === user.id);
    if (!ok) throw new HttpError(400, 'Photos must be images uploaded to this project.', 'validation');
  }

  const now = nowIso();
  // The version guard claims the save; only the writer whose update matched replaces the line items.
  const res = await db
    .prepare(
      `UPDATE daily_reports SET weather = ?, work_summary = ?, delays = ?, visitors = ?, safety_notes = ?, deliveries = ?, version = version + 1, updated_at = ?
        WHERE id = ? AND version = ?`,
    )
    .bind(input.weather ? JSON.stringify(input.weather) : null, input.workSummary ?? null, input.delays ?? null, input.visitors ?? null, input.safetyNotes ?? null, input.deliveries ?? null, now, r.id, r.version)
    .run();
  if (!res.meta.changes) throw new HttpError(409, 'Someone else saved this report. Reload to see their changes.', 'version_conflict');
  const child: D1PreparedStatement[] = [
    db.prepare('DELETE FROM daily_report_labor WHERE report_id = ?').bind(r.id),
    db.prepare('DELETE FROM daily_report_equipment WHERE report_id = ?').bind(r.id),
    db.prepare('DELETE FROM daily_report_photos WHERE report_id = ?').bind(r.id),
  ];
  input.labor.forEach((l, i) =>
    child.push(
      db.prepare('INSERT INTO daily_report_labor (id, report_id, user_id, subcontractor_id, name, trade, workers, hours, notes, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').bind(
        newId('drl'), r.id, l.userId ?? null, l.subcontractorId ?? null, l.name, l.trade ?? null, l.workers, l.hours, l.notes ?? null, i,
      ),
    ),
  );
  input.equipment.forEach((e, i) =>
    child.push(
      db.prepare('INSERT INTO daily_report_equipment (id, report_id, equipment_id, name, hours, idle, notes, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').bind(
        newId('dre'), r.id, e.equipmentId ?? null, e.name, e.hours, e.idle ? 1 : 0, e.notes ?? null, i,
      ),
    ),
  );
  input.photos.forEach((p, i) =>
    child.push(db.prepare('INSERT INTO daily_report_photos (id, report_id, file_id, caption, sort_order) VALUES (?, ?, ?, ?, ?)').bind(newId('drp'), r.id, p.fileId, p.caption ?? null, i)),
  );
  await db.batch(child);
  return c.json({ ok: true, version: r.version + 1 });
});

// ---------------------------------------------------------------- Workflow

dailyReportRoutes.post('/:id/submit', async (c) => {
  const user = c.get('user');
  const { r, access } = await loadReport(c.env, user, c.req.param('id'));
  if (!perms(access, user, r).canEdit) throw new HttpError(409, 'This report cannot be submitted.', 'conflict');
  const full = await c.env.DB.prepare('SELECT work_summary FROM daily_reports WHERE id = ?').bind(r.id).first<{ work_summary: string | null }>();
  if (!full?.work_summary?.trim()) throw new HttpError(400, 'Describe the work performed before submitting.', 'validation');
  const now = nowIso();
  const res = await c.env.DB.prepare("UPDATE daily_reports SET status = 'submitted', submitted_by = ?, submitted_at = ?, reject_reason = NULL, version = version + 1, updated_at = ? WHERE id = ? AND status IN ('draft','rejected')")
    .bind(user.id, now, now, r.id)
    .run();
  if (!res.meta.changes) throw new HttpError(409, 'This report was already submitted.', 'conflict');
  const proj = await c.env.DB.prepare('SELECT name FROM projects WHERE id = ?').bind(r.project_id).first<{ name: string }>();
  const stmts = (await approvers(c.env, r.project_id, user.id)).map((u) =>
    notifyStmt(c.env.DB, u, { type: 'daily_report.submitted', title: `Daily report submitted: ${proj?.name ?? ''}`, body: `${r.report_date} by ${user.name}`, link: `/projects/${r.project_id}/daily-reports/${r.id}` }),
  );
  stmts.push(auditStmt(c.env.DB, { actorId: user.id, action: 'daily_report.submit', entityType: 'daily_report', entityId: r.id, projectId: r.project_id, summary: `${user.name} submitted the daily report for ${r.report_date}` }));
  await c.env.DB.batch(stmts);
  return c.json({ ok: true });
});

dailyReportRoutes.post('/:id/decide', async (c) => {
  const user = c.get('user');
  const { r, access } = await loadReport(c.env, user, c.req.param('id'));
  requireProjectPerm(access, 'daily_reports.approve');
  const input = await body(c, z.object({ action: z.enum(['approve', 'reject', 'reopen']), reason: optText(2000) }));
  if (input.action !== 'approve' && !input.reason) throw new HttpError(400, 'Give a reason.', 'validation');
  const now = nowIso();
  let sql: string;
  let binds: unknown[];
  if (input.action === 'reopen') {
    if (r.status !== 'approved') throw new HttpError(409, 'Only approved reports can be reopened.', 'conflict');
    sql = "UPDATE daily_reports SET status = 'draft', approved_by = NULL, approved_at = NULL, reject_reason = ?, version = version + 1, updated_at = ? WHERE id = ? AND status = 'approved'";
    binds = [input.reason, now, r.id];
  } else {
    if (r.status !== 'submitted') throw new HttpError(409, 'Only submitted reports can be approved or rejected.', 'conflict');
    if (r.submitted_by === user.id) throw new HttpError(403, 'Someone other than the submitter must review this report.', 'forbidden');
    sql =
      input.action === 'approve'
        ? "UPDATE daily_reports SET status = 'approved', approved_by = ?, approved_at = ?, version = version + 1, updated_at = ? WHERE id = ? AND status = 'submitted'"
        : "UPDATE daily_reports SET status = 'rejected', reject_reason = ?, version = version + 1, updated_at = ? WHERE id = ? AND status = 'submitted'";
    binds = input.action === 'approve' ? [user.id, now, now, r.id] : [input.reason, now, r.id];
  }
  const res = await c.env.DB.prepare(sql).bind(...binds).run();
  if (!res.meta.changes) throw new HttpError(409, 'The report changed. Reload and try again.', 'conflict');
  const stmts: D1PreparedStatement[] = [
    auditStmt(c.env.DB, { actorId: user.id, action: `daily_report.${input.action}`, entityType: 'daily_report', entityId: r.id, projectId: r.project_id, summary: `${user.name} ${input.action === 'approve' ? 'approved' : input.action === 'reject' ? 'rejected' : 'reopened'} the daily report for ${r.report_date}`, ip: clientIp(c.req.raw) }),
  ];
  const notify = r.submitted_by && r.submitted_by !== user.id ? r.submitted_by : null;
  if (notify) {
    stmts.push(
      notifyStmt(c.env.DB, notify, {
        type: `daily_report.${input.action}`,
        title: `Daily report ${input.action === 'approve' ? 'approved' : input.action === 'reject' ? 'returned for changes' : 'reopened'}: ${r.report_date}`,
        body: input.reason ?? undefined,
        link: `/projects/${r.project_id}/daily-reports/${r.id}`,
      }),
    );
  }
  await c.env.DB.batch(stmts);
  return c.json({ ok: true });
});

dailyReportRoutes.delete('/:id', async (c) => {
  const user = c.get('user');
  const { r, access } = await loadReport(c.env, user, c.req.param('id'));
  if (!perms(access, user, r).canDelete) throw new HttpError(403, 'Only drafts can be deleted, by their creator or an approver.', 'forbidden');
  await c.env.DB.batch([
    c.env.DB.prepare('UPDATE daily_reports SET deleted_at = ? WHERE id = ?').bind(nowIso(), r.id),
    auditStmt(c.env.DB, { actorId: user.id, action: 'daily_report.delete', entityType: 'daily_report', entityId: r.id, projectId: r.project_id, summary: `${user.name} deleted the draft daily report for ${r.report_date}` }),
  ]);
  return c.json({ ok: true });
});

// ---------------------------------------------------------------- Dashboard

export async function recentDailyReports(env: Env, user: AuthUser) {
  const vis = visibleProjectsClause(user);
  const rows = await env.DB.prepare(
    `SELECT r.id, r.project_id, p.name AS project_name, r.report_date, r.status, su.name AS submitted_by_name,
            (SELECT COALESCE(SUM(workers), 0) FROM daily_report_labor l WHERE l.report_id = r.id) AS workers
       FROM daily_reports r JOIN projects p ON p.id = r.project_id LEFT JOIN users su ON su.id = r.submitted_by
      WHERE r.deleted_at IS NULL AND r.status != 'draft' AND ${vis.sql} ${user.isSubcontractor ? "AND r.status = 'approved'" : ''}
      ORDER BY r.report_date DESC, r.submitted_at DESC LIMIT 8`,
  )
    .bind(...vis.binds)
    .all();
  // Only include reports on projects where the user actually holds daily_reports.view.
  const out = [];
  const seen = new Map<string, boolean>();
  for (const r of rows.results as { project_id: string }[]) {
    if (!seen.has(r.project_id)) {
      const a = await projectAccess(env.DB, user, r.project_id).catch(() => null);
      seen.set(r.project_id, !!a?.permissions.has('daily_reports.view'));
    }
    if (seen.get(r.project_id)) out.push(r);
  }
  return out;
}
