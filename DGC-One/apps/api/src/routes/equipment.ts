import { EQUIPMENT_CATEGORIES, EQUIPMENT_STATUSES } from '@dgc/shared';
import { Hono } from 'hono';
import type { AppEnv, AuthUser, Env } from '../env';
import { auditStmt, notifyStmt } from '../lib/audit';
import { has, projectAccess, requirePerm, usersWithPermission, visibleProjectsClause } from '../lib/authz';
import { registerFileChecker, type FileRow } from '../lib/files';
import { getSetting } from '../lib/settings';
import { HttpError, clientIp, localDate, newId, nowIso, parseJson } from '../lib/util';
import { body, dateStr, optText, z } from '../lib/validate';

/**
 * Equipment and vehicles.
 *
 *  - equipment.view    see the fleet, check equipment in and out, record pre-use
 *                      inspections and meter readings, request reservations
 *  - equipment.manage  add and edit equipment, change status, schedule and
 *                      complete maintenance, approve reservations
 *
 * Subcontractor accounts never see the fleet. QR labels encode the in-app URL
 * (/equipment/<id>), which requires signing in, so a label reveals nothing.
 */
export const equipmentRoutes = new Hono<AppEnv>();

const CATEGORIES = Object.keys(EQUIPMENT_CATEGORIES) as [string, ...string[]];
const STATUSES = Object.keys(EQUIPMENT_STATUSES) as [string, ...string[]];

function requireView(u: AuthUser) {
  requirePerm(u, 'equipment.view');
  if (u.isSubcontractor) throw new HttpError(403, 'Equipment is not available to subcontractor accounts.', 'forbidden');
}
const canManage = (u: AuthUser) => has(u, 'equipment.manage') && !u.isSubcontractor;

interface EquipRow {
  id: string;
  asset_tag: string;
  name: string;
  status: string;
  project_id: string | null;
  assigned_to: string | null;
  hours: number | null;
  odometer: number | null;
  service_interval_hours: number | null;
}

async function loadEquipment(env: Env, id: string) {
  const e = await env.DB.prepare('SELECT * FROM equipment WHERE id = ? AND deleted_at IS NULL').bind(id).first<EquipRow>();
  if (!e) throw new HttpError(404, 'Equipment not found.', 'not_found');
  return e;
}

// Equipment photos are company-level attachments; any fleet viewer may see them.
registerFileChecker('attachment', async (env: Env, user: AuthUser, f: FileRow) => {
  const linked = await env.DB.prepare('SELECT 1 FROM equipment WHERE photo_file_id = ? AND deleted_at IS NULL').bind(f.id).first();
  if (!linked) return undefined;
  return has(user, 'equipment.view') && !user.isSubcontractor;
});

const equipmentManagers = (env: Env, exclude: string) => usersWithPermission(env.DB, 'equipment.manage', exclude);

/** Overdue = past its due date, or the hour meter has reached the due hours. */
const MAINT_DUE_SQL = `(m.status = 'scheduled' AND ((m.due_on IS NOT NULL AND m.due_on <= ?) OR (m.due_hours IS NOT NULL AND e.hours IS NOT NULL AND e.hours >= m.due_hours)))`;

// ---------------------------------------------------------------- List & detail

equipmentRoutes.get('/', async (c) => {
  const user = c.get('user');
  requireView(user);
  const q = (c.req.query('q') ?? '').trim().slice(0, 100);
  const status = c.req.query('status') ?? '';
  const category = c.req.query('category') ?? '';
  const projectId = c.req.query('projectId') ?? '';
  const where = ['e.deleted_at IS NULL'];
  const binds: unknown[] = [];
  if (q) {
    where.push('(e.name LIKE ? OR e.asset_tag LIKE ? OR e.make LIKE ? OR e.model LIKE ? OR e.serial_number LIKE ? OR e.plate LIKE ?)');
    for (let i = 0; i < 6; i++) binds.push(`%${q}%`);
  }
  if (status && STATUSES.includes(status)) {
    where.push('e.status = ?');
    binds.push(status);
  } else if (!status) where.push("e.status != 'retired'");
  if (category && CATEGORIES.includes(category)) {
    where.push('e.category = ?');
    binds.push(category);
  }
  if (projectId === 'yard') where.push('e.project_id IS NULL');
  else if (projectId) {
    where.push('e.project_id = ?');
    binds.push(projectId);
  }
  const today = localDate(await getSetting(c.env.DB, 'company.timezone'));
  const rows = await c.env.DB.prepare(
    `SELECT e.id, e.asset_tag, e.name, e.category, e.make, e.model, e.year, e.status, e.hours, e.odometer, e.is_demo, e.photo_file_id,
            e.project_id, p.name AS project_name, e.assigned_to, u.name AS assigned_name,
            (SELECT MIN(COALESCE(m.due_on, '9999')) FROM equipment_maintenance m WHERE m.equipment_id = e.id AND m.status = 'scheduled') AS next_service_on,
            (SELECT COUNT(*) FROM equipment_maintenance m WHERE m.equipment_id = e.id AND ${MAINT_DUE_SQL}) AS maintenance_due,
            (SELECT condition FROM equipment_events ev WHERE ev.equipment_id = e.id AND ev.type = 'inspection' ORDER BY ev.created_at DESC LIMIT 1) AS last_inspection,
            (SELECT MAX(created_at) FROM equipment_events ev WHERE ev.equipment_id = e.id AND ev.type = 'inspection') AS last_inspection_at
       FROM equipment e LEFT JOIN projects p ON p.id = e.project_id LEFT JOIN users u ON u.id = e.assigned_to
      WHERE ${where.join(' AND ')} ORDER BY e.asset_tag LIMIT 1000`,
  )
    .bind(today, ...binds)
    .all();
  const counts = await c.env.DB.prepare("SELECT status, COUNT(*) AS n FROM equipment WHERE deleted_at IS NULL GROUP BY status").all<{ status: string; n: number }>();
  return c.json({
    items: rows.results.map((r) => ({ ...r, next_service_on: r.next_service_on === '9999' ? null : r.next_service_on })),
    counts: Object.fromEntries(counts.results.map((r) => [r.status, r.n])),
    canManage: canManage(user),
  });
});

equipmentRoutes.get('/reservations', async (c) => {
  const user = c.get('user');
  requireView(user);
  const from = dateStr.safeParse(c.req.query('from')).data ?? localDate(await getSetting(c.env.DB, 'company.timezone'));
  const to = dateStr.safeParse(c.req.query('to')).data ?? '9999-12-31';
  const rows = await c.env.DB.prepare(
    `SELECT r.*, e.asset_tag, e.name AS equipment_name, p.name AS project_name, u.name AS requested_by_name
       FROM equipment_reservations r JOIN equipment e ON e.id = r.equipment_id JOIN projects p ON p.id = r.project_id JOIN users u ON u.id = r.requested_by
      WHERE r.end_date >= ? AND r.start_date <= ? AND r.status IN ('requested','approved') AND e.deleted_at IS NULL
      ORDER BY r.start_date LIMIT 500`,
  )
    .bind(from, to)
    .all();
  return c.json({ items: rows.results });
});

equipmentRoutes.get('/:id', async (c) => {
  const user = c.get('user');
  requireView(user);
  const id = c.req.param('id');
  const db = c.env.DB;
  const e = await db
    .prepare(
      `SELECT e.*, p.name AS project_name, u.name AS assigned_name FROM equipment e
         LEFT JOIN projects p ON p.id = e.project_id LEFT JOIN users u ON u.id = e.assigned_to
        WHERE e.id = ? AND e.deleted_at IS NULL`,
    )
    .bind(id)
    .first();
  if (!e) throw new HttpError(404, 'Equipment not found.', 'not_found');
  const today = localDate(await getSetting(db, 'company.timezone'));
  const [events, maint, res] = await db.batch([
    db.prepare(
      `SELECT ev.*, u.name AS user_name, p.name AS project_name FROM equipment_events ev
         LEFT JOIN users u ON u.id = ev.user_id LEFT JOIN projects p ON p.id = ev.project_id
        WHERE ev.equipment_id = ? ORDER BY ev.created_at DESC LIMIT 100`,
    ).bind(id),
    db.prepare(
      `SELECT m.*, u.name AS completed_by_name, ${MAINT_DUE_SQL.replace(/\?/, `'${today}'`)} AS due
         FROM equipment_maintenance m JOIN equipment e ON e.id = m.equipment_id LEFT JOIN users u ON u.id = m.completed_by
        WHERE m.equipment_id = ? ORDER BY m.status = 'scheduled' DESC, COALESCE(m.completed_on, m.due_on) DESC LIMIT 100`,
    ).bind(id),
    db.prepare(
      `SELECT r.*, p.name AS project_name, u.name AS requested_by_name FROM equipment_reservations r
         JOIN projects p ON p.id = r.project_id JOIN users u ON u.id = r.requested_by
        WHERE r.equipment_id = ? AND r.end_date >= ? AND r.status IN ('requested','approved') ORDER BY r.start_date`,
    ).bind(id, today),
  ]);
  return c.json({
    equipment: e,
    events: (events.results as Record<string, unknown>[]).map((ev) => ({ ...ev, checklist: parseJson(ev.checklist as string | null, null) })),
    maintenance: maint.results,
    reservations: res.results,
    canManage: canManage(user),
  });
});

// ---------------------------------------------------------------- Create / edit

const meter = z.number().min(0).max(10_000_000).nullable().optional();
const equipFields = {
  assetTag: z.string().trim().min(1).max(40).regex(/^[A-Za-z0-9._\-/ ]+$/, 'Letters, numbers and - _ . / only'),
  name: z.string().trim().min(1).max(200),
  category: z.enum(CATEGORIES),
  make: optText(100),
  model: optText(100),
  year: z.number().int().min(1950).max(2100).nullable().optional(),
  serialNumber: optText(100),
  plate: optText(20),
  hours: meter,
  odometer: meter,
  serviceIntervalHours: z.number().positive().max(100_000).nullable().optional(),
  registrationExpiresOn: dateStr.nullable().optional(),
  insuranceExpiresOn: dateStr.nullable().optional(),
  photoFileId: z.string().max(64).nullable().optional(),
  notes: optText(4000),
};

async function checkPhoto(env: Env, user: AuthUser, fileId: string | null | undefined) {
  if (!fileId) return;
  const f = await env.DB.prepare("SELECT uploaded_by, status FROM files WHERE id = ? AND purpose = 'attachment' AND project_id IS NULL")
    .bind(fileId)
    .first<{ uploaded_by: string; status: string }>();
  if (!f || f.uploaded_by !== user.id || f.status !== 'ready') throw new HttpError(400, 'Photo must be an image you uploaded.', 'validation');
}

const COLS: Record<string, string> = {
  assetTag: 'asset_tag',
  name: 'name',
  category: 'category',
  make: 'make',
  model: 'model',
  year: 'year',
  serialNumber: 'serial_number',
  plate: 'plate',
  hours: 'hours',
  odometer: 'odometer',
  serviceIntervalHours: 'service_interval_hours',
  registrationExpiresOn: 'registration_expires_on',
  insuranceExpiresOn: 'insurance_expires_on',
  photoFileId: 'photo_file_id',
  notes: 'notes',
};

async function tagTaken(env: Env, tag: string, exceptId?: string) {
  const r = await env.DB.prepare('SELECT id FROM equipment WHERE asset_tag = ? COLLATE NOCASE').bind(tag).first<{ id: string }>();
  return !!r && r.id !== exceptId;
}

equipmentRoutes.post('/', async (c) => {
  const user = c.get('user');
  requireView(user);
  if (!canManage(user)) throw new HttpError(403, 'You do not have permission to add equipment.', 'forbidden');
  const input = await body(c, z.object(equipFields));
  if (await tagTaken(c.env, input.assetTag)) throw new HttpError(409, `Asset tag ${input.assetTag} is already used.`, 'conflict');
  await checkPhoto(c.env, user, input.photoFileId);
  const id = newId('eqp');
  const now = nowIso();
  const cols = ['id', 'status', 'created_by', 'created_at', 'updated_at'];
  const vals: unknown[] = [id, 'available', user.id, now, now];
  for (const [k, col] of Object.entries(COLS)) {
    const v = (input as Record<string, unknown>)[k];
    if (v !== undefined) {
      cols.push(col);
      vals.push(v);
    }
  }
  await c.env.DB.batch([
    c.env.DB.prepare(`INSERT INTO equipment (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).bind(...vals),
    auditStmt(c.env.DB, { actorId: user.id, action: 'equipment.create', entityType: 'equipment', entityId: id, summary: `${user.name} added ${input.assetTag} ${input.name}`, ip: clientIp(c.req.raw) }),
  ]);
  return c.json({ id }, 201);
});

equipmentRoutes.patch('/:id', async (c) => {
  const user = c.get('user');
  requireView(user);
  if (!canManage(user)) throw new HttpError(403, 'You do not have permission to edit equipment.', 'forbidden');
  const e = await loadEquipment(c.env, c.req.param('id'));
  const input = await body(
    c,
    z.object({
      ...Object.fromEntries(Object.entries(equipFields).map(([k, v]) => [k, (v as z.ZodTypeAny).optional()])),
      status: z.enum(STATUSES).optional(),
      projectId: z.string().max(64).nullable().optional(),
      statusNote: optText(1000),
    }),
  );
  const sets: string[] = [];
  const vals: unknown[] = [];
  const stmts: D1PreparedStatement[] = [];
  const now = nowIso();
  const inp = input as Record<string, unknown>;
  if (typeof inp.assetTag === 'string' && (await tagTaken(c.env, inp.assetTag, e.id))) throw new HttpError(409, `Asset tag ${inp.assetTag} is already used.`, 'conflict');
  if (inp.photoFileId) await checkPhoto(c.env, user, inp.photoFileId as string);
  for (const [k, col] of Object.entries(COLS)) {
    if (inp[k] !== undefined) {
      sets.push(`${col} = ?`);
      vals.push(inp[k]);
    }
  }
  if (input.projectId !== undefined && input.projectId !== e.project_id) {
    if (input.projectId) await projectAccess(c.env.DB, user, input.projectId);
    sets.push('project_id = ?');
    vals.push(input.projectId);
    stmts.push(
      c.env.DB.prepare('INSERT INTO equipment_events (id, equipment_id, type, project_id, user_id, notes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(
        newId('eqe'), e.id, 'move', input.projectId, user.id, input.projectId ? null : 'Returned to yard', now,
      ),
    );
  }
  if (input.status && input.status !== e.status) {
    sets.push('status = ?');
    vals.push(input.status);
    if (input.status !== 'in_use') sets.push('assigned_to = NULL');
    stmts.push(
      c.env.DB.prepare('INSERT INTO equipment_events (id, equipment_id, type, user_id, status, notes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(
        newId('eqe'), e.id, 'status', user.id, input.status, input.statusNote ?? null, now,
      ),
    );
  }
  if (!sets.length) return c.json({ ok: true });
  sets.push('updated_at = ?');
  vals.push(now);
  await c.env.DB.batch([
    c.env.DB.prepare(`UPDATE equipment SET ${sets.join(', ')} WHERE id = ?`).bind(...vals, e.id),
    ...stmts,
    auditStmt(c.env.DB, { actorId: user.id, action: 'equipment.update', entityType: 'equipment', entityId: e.id, summary: `${user.name} updated ${e.asset_tag}`, details: Object.keys(input), ip: clientIp(c.req.raw) }),
  ]);
  return c.json({ ok: true });
});

equipmentRoutes.delete('/:id', async (c) => {
  const user = c.get('user');
  requireView(user);
  if (!canManage(user)) throw new HttpError(403, 'You do not have permission to delete equipment.', 'forbidden');
  const e = await loadEquipment(c.env, c.req.param('id'));
  await c.env.DB.batch([
    // Free the asset tag so it can be reused on a replacement unit.
    c.env.DB.prepare("UPDATE equipment SET deleted_at = ?, asset_tag = asset_tag || '~' || ? WHERE id = ?").bind(nowIso(), e.id.slice(-6), e.id),
    auditStmt(c.env.DB, { actorId: user.id, action: 'equipment.delete', entityType: 'equipment', entityId: e.id, summary: `${user.name} deleted ${e.asset_tag} ${e.name}`, ip: clientIp(c.req.raw) }),
  ]);
  return c.json({ ok: true });
});

// ---------------------------------------------------------------- Field actions

/** Meter readings may only go up, except when a manager corrects them. */
function checkMeters(user: AuthUser, e: EquipRow, hours?: number | null, odometer?: number | null) {
  if (canManage(user)) return;
  if (hours != null && e.hours != null && hours < e.hours) throw new HttpError(400, `Hour meter cannot go below the last reading (${e.hours}).`, 'validation');
  if (odometer != null && e.odometer != null && odometer < e.odometer) throw new HttpError(400, `Odometer cannot go below the last reading (${e.odometer}).`, 'validation');
}

function meterSets(hours?: number | null, odometer?: number | null) {
  const sets: string[] = [];
  const vals: unknown[] = [];
  if (hours != null) {
    sets.push('hours = ?');
    vals.push(hours);
  }
  if (odometer != null) {
    sets.push('odometer = ?');
    vals.push(odometer);
  }
  return { sets, vals };
}

equipmentRoutes.post('/:id/check-out', async (c) => {
  const user = c.get('user');
  requireView(user);
  const e = await loadEquipment(c.env, c.req.param('id'));
  const input = await body(c, z.object({ projectId: z.string().max(64).nullable().optional(), assigneeId: z.string().max(64).optional(), hours: meter, odometer: meter, notes: optText(1000) }));
  if (e.status !== 'available') throw new HttpError(409, `${e.asset_tag} is not available (${EQUIPMENT_STATUSES[e.status as keyof typeof EQUIPMENT_STATUSES] ?? e.status}).`, 'conflict');
  let assignee = user.id;
  if (input.assigneeId && input.assigneeId !== user.id) {
    if (!canManage(user)) throw new HttpError(403, 'Only equipment managers can check equipment out to someone else.', 'forbidden');
    const u = await c.env.DB.prepare("SELECT u.id FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = ? AND u.status = 'active' AND r.key != 'subcontractor'").bind(input.assigneeId).first();
    if (!u) throw new HttpError(400, 'Unknown employee.', 'validation');
    assignee = input.assigneeId;
  }
  const projectId = input.projectId === undefined ? e.project_id : input.projectId;
  if (projectId) await projectAccess(c.env.DB, user, projectId);
  checkMeters(user, e, input.hours, input.odometer);
  const m = meterSets(input.hours, input.odometer);
  const now = nowIso();
  const r = await c.env.DB.batch([
    c.env.DB.prepare(`UPDATE equipment SET status = 'in_use', assigned_to = ?, project_id = ?, ${[...m.sets, 'updated_at = ?'].join(', ')} WHERE id = ? AND status = 'available'`).bind(
      assignee, projectId, ...m.vals, now, e.id,
    ),
    c.env.DB.prepare('INSERT INTO equipment_events (id, equipment_id, type, project_id, user_id, hours, odometer, notes, created_at) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE changes() > 0').bind(
      newId('eqe'), e.id, 'check_out', projectId, assignee, input.hours ?? null, input.odometer ?? null, input.notes ?? null, now,
    ),
  ]);
  if (!r[0].meta.changes) throw new HttpError(409, 'Someone else just checked this out.', 'conflict');
  return c.json({ ok: true });
});

equipmentRoutes.post('/:id/check-in', async (c) => {
  const user = c.get('user');
  requireView(user);
  const e = await loadEquipment(c.env, c.req.param('id'));
  const input = await body(c, z.object({ hours: meter, odometer: meter, condition: z.enum(['ok', 'issue']).default('ok'), notes: optText(2000), returnToYard: z.boolean().optional() }));
  if (e.status !== 'in_use') throw new HttpError(409, `${e.asset_tag} is not checked out.`, 'conflict');
  if (e.assigned_to !== user.id && !canManage(user)) throw new HttpError(403, 'Only the person who has it, or an equipment manager, can check it in.', 'forbidden');
  if (input.condition === 'issue' && !input.notes) throw new HttpError(400, 'Describe the problem.', 'validation');
  checkMeters(user, e, input.hours, input.odometer);
  const m = meterSets(input.hours, input.odometer);
  const now = nowIso();
  const stmts = [
    c.env.DB.prepare(`UPDATE equipment SET status = 'available', assigned_to = NULL${input.returnToYard ? ', project_id = NULL' : ''}, ${[...m.sets, 'updated_at = ?'].join(', ')} WHERE id = ?`).bind(...m.vals, now, e.id),
    c.env.DB.prepare('INSERT INTO equipment_events (id, equipment_id, type, project_id, user_id, hours, odometer, condition, notes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').bind(
      newId('eqe'), e.id, 'check_in', input.returnToYard ? null : e.project_id, user.id, input.hours ?? null, input.odometer ?? null, input.condition, input.notes ?? null, now,
    ),
  ];
  if (input.condition === 'issue') {
    for (const m of await equipmentManagers(c.env, user.id)) {
      stmts.push(notifyStmt(c.env.DB, m, { type: 'equipment.issue', title: `Problem reported on ${e.asset_tag} ${e.name}`, body: input.notes ?? undefined, link: `/equipment/${e.id}` }));
    }
  }
  await c.env.DB.batch(stmts);
  return c.json({ ok: true });
});

equipmentRoutes.post('/:id/inspection', async (c) => {
  const user = c.get('user');
  requireView(user);
  const e = await loadEquipment(c.env, c.req.param('id'));
  const input = await body(
    c,
    z.object({
      checklist: z.array(z.object({ label: z.string().trim().min(1).max(200), ok: z.boolean() })).min(1).max(50),
      hours: meter,
      odometer: meter,
      notes: optText(2000),
      tagOut: z.boolean().optional(),
    }),
  );
  if (e.status === 'retired') throw new HttpError(409, 'This equipment is retired.', 'conflict');
  const issue = input.checklist.some((i) => !i.ok);
  if (issue && !input.notes) throw new HttpError(400, 'Describe the failed items.', 'validation');
  checkMeters(user, e, input.hours, input.odometer);
  const m = meterSets(input.hours, input.odometer);
  const now = nowIso();
  const stmts: D1PreparedStatement[] = [
    c.env.DB.prepare('INSERT INTO equipment_events (id, equipment_id, type, project_id, user_id, hours, odometer, condition, checklist, notes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').bind(
      newId('eqe'), e.id, 'inspection', e.project_id, user.id, input.hours ?? null, input.odometer ?? null, issue ? 'issue' : 'ok', JSON.stringify(input.checklist), input.notes ?? null, now,
    ),
  ];
  // Anyone who finds a defect may tag the machine out of service. Only a manager can put it back.
  const tagOut = issue && input.tagOut;
  if (m.sets.length || tagOut) {
    const sets = [...m.sets, 'updated_at = ?'];
    const vals = [...m.vals, now];
    if (tagOut) sets.push("status = 'out_of_service'", 'assigned_to = NULL');
    stmts.push(c.env.DB.prepare(`UPDATE equipment SET ${sets.join(', ')} WHERE id = ?`).bind(...vals, e.id));
  }
  if (tagOut) {
    stmts.push(
      c.env.DB.prepare('INSERT INTO equipment_events (id, equipment_id, type, user_id, status, notes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').bind(
        newId('eqe'), e.id, 'status', user.id, 'out_of_service', 'Tagged out after failed pre-use inspection', now,
      ),
    );
  }
  if (issue) {
    for (const mgr of await equipmentManagers(c.env, user.id)) {
      stmts.push(
        notifyStmt(c.env.DB, mgr, {
          type: 'equipment.issue',
          title: `${tagOut ? 'Tagged out: ' : 'Failed inspection: '}${e.asset_tag} ${e.name}`,
          body: `${user.name}: ${input.checklist.filter((i) => !i.ok).map((i) => i.label).join('; ')}. ${input.notes ?? ''}`,
          link: `/equipment/${e.id}`,
        }),
      );
    }
  }
  await c.env.DB.batch(stmts);
  return c.json({ ok: true, condition: issue ? 'issue' : 'ok', taggedOut: !!tagOut });
});

equipmentRoutes.post('/:id/meter', async (c) => {
  const user = c.get('user');
  requireView(user);
  const e = await loadEquipment(c.env, c.req.param('id'));
  const input = await body(c, z.object({ hours: meter, odometer: meter, notes: optText(1000) }));
  if (input.hours == null && input.odometer == null) throw new HttpError(400, 'Enter a reading.', 'validation');
  checkMeters(user, e, input.hours, input.odometer);
  const m = meterSets(input.hours, input.odometer);
  const now = nowIso();
  await c.env.DB.batch([
    c.env.DB.prepare(`UPDATE equipment SET ${[...m.sets, 'updated_at = ?'].join(', ')} WHERE id = ?`).bind(...m.vals, now, e.id),
    c.env.DB.prepare('INSERT INTO equipment_events (id, equipment_id, type, project_id, user_id, hours, odometer, notes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').bind(
      newId('eqe'), e.id, 'meter', e.project_id, user.id, input.hours ?? null, input.odometer ?? null, input.notes ?? null, now,
    ),
  ]);
  return c.json({ ok: true });
});

// ---------------------------------------------------------------- Maintenance

equipmentRoutes.post('/:id/maintenance', async (c) => {
  const user = c.get('user');
  requireView(user);
  if (!canManage(user)) throw new HttpError(403, 'You do not have permission to schedule maintenance.', 'forbidden');
  const e = await loadEquipment(c.env, c.req.param('id'));
  const input = await body(
    c,
    z.object({
      kind: z.enum(['service', 'repair', 'inspection']),
      title: z.string().trim().min(1).max(200),
      dueOn: dateStr.nullable().optional(),
      dueHours: z.number().min(0).max(10_000_000).nullable().optional(),
      vendor: optText(200),
      notes: optText(4000),
      // Record work that was already done instead of scheduling it.
      completedOn: dateStr.nullable().optional(),
      hoursAt: meter,
      costCents: z.number().int().min(0).max(1e11).nullable().optional(),
    }),
  );
  if (!input.completedOn && !input.dueOn && input.dueHours == null) throw new HttpError(400, 'Enter a due date or due hours.', 'validation');
  const id = newId('emt');
  const now = nowIso();
  const done = !!input.completedOn;
  await c.env.DB.prepare(
    `INSERT INTO equipment_maintenance (id, equipment_id, kind, title, due_on, due_hours, status, completed_on, completed_by, hours_at, cost_cents, vendor, notes, created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(id, e.id, input.kind, input.title, input.dueOn ?? null, input.dueHours ?? null, done ? 'done' : 'scheduled', input.completedOn ?? null, done ? user.id : null, input.hoursAt ?? null, input.costCents ?? null, input.vendor ?? null, input.notes ?? null, user.id, now, now)
    .run();
  return c.json({ id }, 201);
});

equipmentRoutes.patch('/maintenance/:mid', async (c) => {
  const user = c.get('user');
  requireView(user);
  if (!canManage(user)) throw new HttpError(403, 'You do not have permission to update maintenance.', 'forbidden');
  const m = await c.env.DB.prepare('SELECT * FROM equipment_maintenance WHERE id = ?').bind(c.req.param('mid')).first<{ id: string; equipment_id: string; kind: string; title: string; status: string }>();
  if (!m) throw new HttpError(404, 'Maintenance record not found.', 'not_found');
  const e = await loadEquipment(c.env, m.equipment_id);
  const input = await body(
    c,
    z.object({
      status: z.enum(['scheduled', 'done', 'cancelled']).optional(),
      title: z.string().trim().min(1).max(200).optional(),
      dueOn: dateStr.nullable().optional(),
      dueHours: z.number().min(0).max(10_000_000).nullable().optional(),
      completedOn: dateStr.nullable().optional(),
      hoursAt: meter,
      costCents: z.number().int().min(0).max(1e11).nullable().optional(),
      vendor: optText(200),
      notes: optText(4000),
      scheduleNext: z.boolean().optional(),
    }),
  );
  const now = nowIso();
  const tz = await getSetting(c.env.DB, 'company.timezone');
  const sets: string[] = ['updated_at = ?'];
  const vals: unknown[] = [now];
  const map: Record<string, string> = { title: 'title', dueOn: 'due_on', dueHours: 'due_hours', hoursAt: 'hours_at', costCents: 'cost_cents', vendor: 'vendor', notes: 'notes', completedOn: 'completed_on' };
  for (const [k, col] of Object.entries(map)) {
    const v = (input as Record<string, unknown>)[k];
    if (v !== undefined) {
      sets.push(`${col} = ?`);
      vals.push(v);
    }
  }
  const stmts: D1PreparedStatement[] = [];
  if (input.status && input.status !== m.status) {
    sets.push('status = ?');
    vals.push(input.status);
    if (input.status === 'done') {
      sets.push('completed_by = ?');
      vals.push(user.id);
      if (input.completedOn === undefined) {
        sets.push('completed_on = ?');
        vals.push(localDate(tz));
      }
      if (input.hoursAt === undefined && e.hours != null) {
        sets.push('hours_at = ?');
        vals.push(e.hours);
      }
      // Regular services repeat on the machine's service interval.
      const at = input.hoursAt ?? e.hours;
      if (m.kind === 'service' && input.scheduleNext !== false && e.service_interval_hours && at != null) {
        stmts.push(
          c.env.DB.prepare(
            `INSERT INTO equipment_maintenance (id, equipment_id, kind, title, due_hours, status, created_by, created_at, updated_at) VALUES (?, ?, 'service', ?, ?, 'scheduled', ?, ?, ?)`,
          ).bind(newId('emt'), e.id, m.title, at + e.service_interval_hours, user.id, now, now),
        );
      }
    }
  }
  await c.env.DB.batch([c.env.DB.prepare(`UPDATE equipment_maintenance SET ${sets.join(', ')} WHERE id = ?`).bind(...vals, m.id), ...stmts]);
  return c.json({ ok: true, scheduledNext: stmts.length > 0 });
});

// ---------------------------------------------------------------- Reservations

async function reservationConflict(env: Env, equipmentId: string, start: string, end: string, exceptId = '') {
  return env.DB.prepare(
    `SELECT r.id, r.start_date, r.end_date, p.name AS project_name FROM equipment_reservations r JOIN projects p ON p.id = r.project_id
      WHERE r.equipment_id = ? AND r.status = 'approved' AND r.id != ? AND r.start_date <= ? AND r.end_date >= ? LIMIT 1`,
  )
    .bind(equipmentId, exceptId, end, start)
    .first<{ id: string; start_date: string; end_date: string; project_name: string }>();
}

equipmentRoutes.post('/:id/reservations', async (c) => {
  const user = c.get('user');
  requireView(user);
  const e = await loadEquipment(c.env, c.req.param('id'));
  const input = await body(c, z.object({ projectId: z.string().max(64), startDate: dateStr, endDate: dateStr, notes: optText(1000) }));
  if (input.endDate < input.startDate) throw new HttpError(400, 'The end date is before the start date.', 'validation');
  if (e.status === 'retired') throw new HttpError(409, 'This equipment is retired.', 'conflict');
  await projectAccess(c.env.DB, user, input.projectId);
  const clash = await reservationConflict(c.env, e.id, input.startDate, input.endDate);
  if (clash) throw new HttpError(409, `Already reserved for ${clash.project_name} from ${clash.start_date} to ${clash.end_date}.`, 'conflict');
  const id = newId('ers');
  const approved = canManage(user);
  const now = nowIso();
  const stmts = [
    c.env.DB.prepare(
      'INSERT INTO equipment_reservations (id, equipment_id, project_id, requested_by, start_date, end_date, status, notes, decided_by, decided_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).bind(id, e.id, input.projectId, user.id, input.startDate, input.endDate, approved ? 'approved' : 'requested', input.notes ?? null, approved ? user.id : null, approved ? now : null, now),
  ];
  if (!approved) {
    for (const m of await equipmentManagers(c.env, user.id)) {
      stmts.push(notifyStmt(c.env.DB, m, { type: 'equipment.reservation', title: `${user.name} requested ${e.asset_tag} ${e.name}`, body: `${input.startDate} to ${input.endDate}`, link: `/equipment/${e.id}` }));
    }
  }
  await c.env.DB.batch(stmts);
  return c.json({ id, status: approved ? 'approved' : 'requested' }, 201);
});

equipmentRoutes.patch('/reservations/:rid', async (c) => {
  const user = c.get('user');
  requireView(user);
  const r = await c.env.DB.prepare('SELECT * FROM equipment_reservations WHERE id = ?').bind(c.req.param('rid')).first<{
    id: string; equipment_id: string; requested_by: string; status: string; start_date: string; end_date: string;
  }>();
  if (!r) throw new HttpError(404, 'Reservation not found.', 'not_found');
  const e = await loadEquipment(c.env, r.equipment_id);
  const input = await body(c, z.object({ status: z.enum(['approved', 'declined', 'cancelled']), note: optText(1000) }));
  if (input.status === 'cancelled') {
    if (r.requested_by !== user.id && !canManage(user)) throw new HttpError(403, 'Only the requester or an equipment manager can cancel this.', 'forbidden');
    if (!['requested', 'approved'].includes(r.status)) throw new HttpError(409, 'This reservation is already closed.', 'conflict');
  } else {
    if (!canManage(user)) throw new HttpError(403, 'Only equipment managers can approve or decline reservations.', 'forbidden');
    if (r.status !== 'requested') throw new HttpError(409, 'This reservation was already decided.', 'conflict');
    if (input.status === 'approved') {
      const clash = await reservationConflict(c.env, e.id, r.start_date, r.end_date, r.id);
      if (clash) throw new HttpError(409, `Overlaps an approved reservation for ${clash.project_name} (${clash.start_date} to ${clash.end_date}).`, 'conflict');
    }
  }
  const stmts = [
    c.env.DB.prepare('UPDATE equipment_reservations SET status = ?, decided_by = ?, decided_at = ?, decision_note = ? WHERE id = ?').bind(input.status, user.id, nowIso(), input.note ?? null, r.id),
  ];
  if (r.requested_by !== user.id) {
    stmts.push(notifyStmt(c.env.DB, r.requested_by, { type: 'equipment.reservation', title: `Reservation ${input.status}: ${e.asset_tag} ${e.name}`, body: input.note ?? `${r.start_date} to ${r.end_date}`, link: `/equipment/${e.id}` }));
  }
  await c.env.DB.batch(stmts);
  return c.json({ ok: true });
});

// ---------------------------------------------------------------- Dashboard

export async function equipmentSummary(env: Env, user: AuthUser) {
  if (!has(user, 'equipment.view') || user.isSubcontractor) return null;
  const today = localDate(await getSetting(env.DB, 'company.timezone'));
  const vis = visibleProjectsClause(user);
  const [counts, attention] = await env.DB.batch([
    env.DB.prepare("SELECT status, COUNT(*) AS n FROM equipment WHERE deleted_at IS NULL AND status != 'retired' GROUP BY status"),
    env.DB.prepare(
      `SELECT e.id, e.asset_tag, e.name, e.status, p.name AS project_name,
              (SELECT COUNT(*) FROM equipment_maintenance m WHERE m.equipment_id = e.id AND ${MAINT_DUE_SQL}) AS maintenance_due
         FROM equipment e LEFT JOIN projects p ON p.id = e.project_id
        WHERE e.deleted_at IS NULL AND (e.status = 'out_of_service' OR EXISTS (SELECT 1 FROM equipment_maintenance m WHERE m.equipment_id = e.id AND ${MAINT_DUE_SQL}))
          AND (e.project_id IS NULL OR e.project_id IN (SELECT p.id FROM projects p WHERE ${vis.sql}))
        ORDER BY e.status = 'out_of_service' DESC, e.asset_tag LIMIT 8`,
    ).bind(today, today, ...vis.binds),
  ]);
  return {
    counts: Object.fromEntries((counts.results as { status: string; n: number }[]).map((r) => [r.status, r.n])),
    attention: attention.results,
  };
}
