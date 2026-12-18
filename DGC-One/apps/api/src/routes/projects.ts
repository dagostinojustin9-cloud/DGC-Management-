import { PROJECT_ROLES, type ProjectRole } from '@dgc/shared';
import { Hono, type Context } from 'hono';
import type { AppEnv } from '../env';
import { auditStmt } from '../lib/audit';
import { has, projectAccess, requirePerm, requireProjectPerm, visibleProjectsClause } from '../lib/authz';
import { HttpError, clampInt, clientIp, newId, nowIso } from '../lib/util';
import { body, dateStr, optText, z } from '../lib/validate';
import { expectedProgress } from './dashboard';
import { serveObject } from '../lib/files';

export const projectRoutes = new Hono<AppEnv>();

const STATUSES = ['planning', 'active', 'on_hold', 'completed', 'archived'] as const;

projectRoutes.get('/', async (c) => {
  const user = c.get('user');
  const vis = visibleProjectsClause(user);
  const status = c.req.query('status');
  const q = (c.req.query('q') ?? '').trim().slice(0, 100);
  const where = [vis.sql];
  const binds: unknown[] = [...vis.binds];
  if (status === 'all') {
    /* include archived */
  } else if (status && (STATUSES as readonly string[]).includes(status)) {
    where.push('p.status = ?');
    binds.push(status);
  } else {
    where.push("p.status != 'archived'");
  }
  if (q) {
    where.push('(p.name LIKE ? OR p.number LIKE ? OR p.address LIKE ? OR p.city LIKE ?)');
    binds.push(`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`);
  }
  const canBudget = has(user, 'projects.view_budget');
  const rows = await c.env.DB.prepare(
    `SELECT p.id, p.number, p.name, p.address, p.city, p.state, p.status, p.progress_percent, p.start_date,
            p.estimated_completion_date, p.cover_photo_key, p.is_demo, ${canBudget ? 'p.budget_cents' : 'NULL AS budget_cents'},
            pm.name AS project_manager_name, su.name AS superintendent_name,
            (SELECT COUNT(*) FROM project_members m WHERE m.project_id = p.id) AS member_count
       FROM projects p
       LEFT JOIN users pm ON pm.id = p.project_manager_id
       LEFT JOIN users su ON su.id = p.superintendent_id
      WHERE ${where.join(' AND ')}
      ORDER BY CASE p.status WHEN 'active' THEN 0 WHEN 'planning' THEN 1 WHEN 'on_hold' THEN 2 WHEN 'completed' THEN 3 ELSE 4 END, p.name
      LIMIT 500`,
  )
    .bind(...binds)
    .all<{ start_date: string | null; estimated_completion_date: string | null; cover_photo_key: string | null; id: string }>();
  return c.json({
    items: rows.results.map((p) => ({
      ...p,
      cover_photo_url: p.cover_photo_key ? `/api/projects/${p.id}/cover` : null,
      expected_progress: (() => {
        const e = expectedProgress(p.start_date, p.estimated_completion_date);
        return e === null ? null : Math.round(e);
      })(),
    })),
  });
});

const projectInput = z.object({
  number: optText(40),
  name: z.string().min(1).max(200),
  description: optText(5000),
  address: optText(300),
  city: optText(100),
  state: optText(40),
  zip: optText(20),
  latitude: z.number().min(-90).max(90).nullable().optional(),
  longitude: z.number().min(-180).max(180).nullable().optional(),
  clientName: optText(200),
  projectManagerId: z.string().max(64).nullable().optional(),
  superintendentId: z.string().max(64).nullable().optional(),
  startDate: dateStr.nullable().optional(),
  estimatedCompletionDate: dateStr.nullable().optional(),
  budgetCents: z.number().int().min(0).max(1e13).nullable().optional(),
  status: z.enum(STATUSES).optional(),
  progressPercent: z.number().min(0).max(100).optional(),
});

const COLS: Record<string, string> = {
  number: 'number',
  name: 'name',
  description: 'description',
  address: 'address',
  city: 'city',
  state: 'state',
  zip: 'zip',
  latitude: 'latitude',
  longitude: 'longitude',
  clientName: 'client_name',
  projectManagerId: 'project_manager_id',
  superintendentId: 'superintendent_id',
  startDate: 'start_date',
  estimatedCompletionDate: 'estimated_completion_date',
  budgetCents: 'budget_cents',
  status: 'status',
  progressPercent: 'progress_percent',
};

projectRoutes.post('/', async (c) => {
  const user = c.get('user');
  requirePerm(user, 'projects.create');
  const input = await body(c, projectInput);
  if (input.status === 'archived') throw new HttpError(400, 'Create the project first, then archive it.');
  const db = c.env.DB;
  const id = newId('prj');
  const cols = ['id', 'created_by'];
  const vals: unknown[] = [id, user.id];
  for (const [k, col] of Object.entries(COLS)) {
    if (k in input) {
      cols.push(col);
      vals.push((input as Record<string, unknown>)[k] ?? null);
    }
  }
  const stmts = [
    db.prepare(`INSERT INTO projects (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`).bind(...vals),
    auditStmt(db, {
      actorId: user.id,
      action: 'project.create',
      entityType: 'project',
      entityId: id,
      projectId: id,
      summary: `${user.name} created project ${input.name}`,
      ip: clientIp(c.req.raw),
    }),
  ];
  // The PM and superintendent are automatically project members.
  const members: [string, ProjectRole][] = [];
  if (input.projectManagerId) members.push([input.projectManagerId, 'project_manager']);
  if (input.superintendentId && input.superintendentId !== input.projectManagerId) members.push([input.superintendentId, 'superintendent']);
  if (!members.some(([u]) => u === user.id)) members.push([user.id, 'member']);
  for (const [uid, role] of members) {
    stmts.push(db.prepare('INSERT OR IGNORE INTO project_members (project_id, user_id, project_role) VALUES (?, ?, ?)').bind(id, uid, role));
  }
  try {
    await db.batch(stmts);
  } catch (e) {
    if (String(e).includes('UNIQUE')) throw new HttpError(409, 'That job number is already used by another project.');
    if (String(e).includes('FOREIGN KEY')) throw new HttpError(400, 'Selected project manager or superintendent does not exist.');
    throw e;
  }
  return c.json({ id }, 201);
});

projectRoutes.get('/:id', async (c) => {
  const user = c.get('user');
  const id = c.req.param('id');
  const access = await projectAccess(c.env.DB, user, id);
  const db = c.env.DB;
  const canBudget = access.permissions.has('projects.view_budget');
  const [proj, members, subs, milestones, counts, contacts] = await db.batch([
    db
      .prepare(
        `SELECT p.*, pm.name AS project_manager_name, su.name AS superintendent_name
           FROM projects p LEFT JOIN users pm ON pm.id = p.project_manager_id LEFT JOIN users su ON su.id = p.superintendent_id
          WHERE p.id = ?`,
      )
      .bind(id),
    db
      .prepare(
        `SELECT u.id, u.name, u.title, u.email, u.phone, u.mobile, m.project_role, r.name AS company_role
           FROM project_members m JOIN users u ON u.id = m.user_id JOIN roles r ON r.id = u.role_id
          WHERE m.project_id = ? ORDER BY u.name`,
      )
      .bind(id),
    db
      .prepare(
        `SELECT s.id, s.company_name, s.trade, s.contact_name, s.phone, s.email, ps.scope, ps.start_date, ps.end_date
           FROM project_subcontractors ps JOIN subcontractors s ON s.id = ps.subcontractor_id
          WHERE ps.project_id = ? ORDER BY s.company_name`,
      )
      .bind(id),
    db.prepare('SELECT * FROM milestones WHERE project_id = ? ORDER BY due_date').bind(id),
    db
      .prepare(
        `SELECT COUNT(*) AS tasks, SUM(status = 'done') AS tasks_done, SUM(status != 'done' AND end_date < date('now')) AS tasks_overdue
           FROM tasks WHERE project_id = ?`,
      )
      .bind(id),
    // Outside contacts (owner, architect…) are internal: subcontractor accounts do not see them.
    db.prepare(`SELECT id, name, company, role, email, phone, mobile, notes, is_demo FROM project_contacts WHERE project_id = ? AND ? = 0 ORDER BY CASE role WHEN 'owner' THEN 0 WHEN 'architect' THEN 1 WHEN 'engineer' THEN 2 ELSE 3 END, name`).bind(id, user.isSubcontractor ? 1 : 0),
  ]);
  const p = proj.results[0] as Record<string, unknown> & { start_date: string | null; estimated_completion_date: string | null };
  if (!canBudget) p.budget_cents = null;
  const expected = expectedProgress(p.start_date, p.estimated_completion_date);
  return c.json({
    project: {
      ...p,
      cover_photo_url: p.cover_photo_key ? `/api/projects/${id}/cover` : null,
      expected_progress: expected === null ? null : Math.round(expected),
    },
    members: members.results,
    subcontractors: subs.results,
    contacts: contacts.results,
    milestones: milestones.results,
    taskCounts: counts.results[0],
    access: {
      projectRole: access.projectRole,
      member: access.member,
      permissions: [...access.permissions].sort(),
    },
  });
});

projectRoutes.patch('/:id', async (c) => {
  const user = c.get('user');
  const id = c.req.param('id');
  const access = await projectAccess(c.env.DB, user, id);
  requireProjectPerm(access, 'projects.edit');
  const input = await body(c, projectInput.partial());
  if (input.status === 'archived') {
    throw new HttpError(400, 'Use the archive action to archive a project.');
  }
  if ('budgetCents' in input && !access.permissions.has('projects.view_budget')) {
    throw new HttpError(403, 'You do not have permission to change the budget.');
  }
  const sets: string[] = [];
  const binds: unknown[] = [];
  for (const [k, col] of Object.entries(COLS)) {
    if (k in input) {
      sets.push(`${col} = ?`);
      binds.push((input as Record<string, unknown>)[k] ?? null);
    }
  }
  if (!sets.length) return c.json({ ok: true });
  sets.push('updated_at = ?');
  binds.push(nowIso());
  const db = c.env.DB;
  const name = await db.prepare('SELECT name FROM projects WHERE id = ?').bind(id).first<{ name: string }>();
  try {
    await db.batch([
      db.prepare(`UPDATE projects SET ${sets.join(', ')} WHERE id = ?`).bind(...binds, id),
      auditStmt(db, {
        actorId: user.id,
        action: 'project.update',
        entityType: 'project',
        entityId: id,
        projectId: id,
        summary: `${user.name} updated project ${input.name ?? name?.name ?? ''}`.trim(),
        details: input,
        ip: clientIp(c.req.raw),
      }),
    ]);
  } catch (e) {
    if (String(e).includes('UNIQUE')) throw new HttpError(409, 'That job number is already used by another project.');
    throw e;
  }
  return c.json({ ok: true });
});

projectRoutes.post('/:id/archive', async (c) => {
  const user = c.get('user');
  const id = c.req.param('id');
  const access = await projectAccess(c.env.DB, user, id);
  requireProjectPerm(access, 'projects.archive');
  const { archived } = await body(c, z.object({ archived: z.boolean() }));
  const db = c.env.DB;
  const p = await db.prepare('SELECT name FROM projects WHERE id = ?').bind(id).first<{ name: string }>();
  await db.batch([
    db
      .prepare(`UPDATE projects SET status = ?, archived_at = ?, updated_at = ? WHERE id = ?`)
      .bind(archived ? 'archived' : 'completed', archived ? nowIso() : null, nowIso(), id),
    auditStmt(db, {
      actorId: user.id,
      action: archived ? 'project.archive' : 'project.restore',
      entityType: 'project',
      entityId: id,
      projectId: id,
      summary: `${user.name} ${archived ? 'archived' : 'restored'} project ${p?.name}`,
      ip: clientIp(c.req.raw),
    }),
  ]);
  return c.json({ ok: true });
});

// --------------------------------------------------------------- Members

projectRoutes.put('/:id/members/:userId', async (c) => {
  const user = c.get('user');
  const { id, userId } = c.req.param();
  const access = await projectAccess(c.env.DB, user, id);
  requireProjectPerm(access, 'projects.manage_members');
  const { projectRole } = await body(c, z.object({ projectRole: z.enum(Object.keys(PROJECT_ROLES) as [ProjectRole, ...ProjectRole[]]) }));
  const db = c.env.DB;
  const target = await db.prepare("SELECT name FROM users WHERE id = ? AND status = 'active'").bind(userId).first<{ name: string }>();
  if (!target) throw new HttpError(404, 'Employee not found.');
  await db.batch([
    db
      .prepare(
        'INSERT INTO project_members (project_id, user_id, project_role) VALUES (?, ?, ?) ON CONFLICT(project_id, user_id) DO UPDATE SET project_role = excluded.project_role',
      )
      .bind(id, userId, projectRole),
    auditStmt(db, {
      actorId: user.id,
      action: 'project.member_set',
      entityType: 'project',
      entityId: id,
      projectId: id,
      summary: `${user.name} assigned ${target.name} as ${PROJECT_ROLES[projectRole]}`,
      ip: clientIp(c.req.raw),
    }),
  ]);
  return c.json({ ok: true });
});

projectRoutes.delete('/:id/members/:userId', async (c) => {
  const user = c.get('user');
  const { id, userId } = c.req.param();
  const access = await projectAccess(c.env.DB, user, id);
  requireProjectPerm(access, 'projects.manage_members');
  const db = c.env.DB;
  const target = await db.prepare('SELECT name FROM users WHERE id = ?').bind(userId).first<{ name: string }>();
  await db.batch([
    db.prepare('DELETE FROM project_members WHERE project_id = ? AND user_id = ?').bind(id, userId),
    auditStmt(db, {
      actorId: user.id,
      action: 'project.member_remove',
      entityType: 'project',
      entityId: id,
      projectId: id,
      summary: `${user.name} removed ${target?.name ?? 'an employee'} from the project`,
      ip: clientIp(c.req.raw),
    }),
  ]);
  return c.json({ ok: true });
});

projectRoutes.put('/:id/subcontractors/:subId', async (c) => {
  const user = c.get('user');
  const { id, subId } = c.req.param();
  const access = await projectAccess(c.env.DB, user, id);
  requireProjectPerm(access, 'projects.manage_members');
  const input = await body(c, z.object({ scope: optText(500), startDate: dateStr.nullable().optional(), endDate: dateStr.nullable().optional() }));
  const db = c.env.DB;
  const sub = await db.prepare('SELECT company_name FROM subcontractors WHERE id = ?').bind(subId).first<{ company_name: string }>();
  if (!sub) throw new HttpError(404, 'Subcontractor not found.');
  await db.batch([
    db
      .prepare(
        `INSERT INTO project_subcontractors (project_id, subcontractor_id, scope, start_date, end_date) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(project_id, subcontractor_id) DO UPDATE SET scope = excluded.scope, start_date = excluded.start_date, end_date = excluded.end_date`,
      )
      .bind(id, subId, input.scope ?? null, input.startDate ?? null, input.endDate ?? null),
    auditStmt(db, {
      actorId: user.id,
      action: 'project.subcontractor_set',
      entityType: 'project',
      entityId: id,
      projectId: id,
      summary: `${user.name} assigned subcontractor ${sub.company_name}`,
      ip: clientIp(c.req.raw),
    }),
  ]);
  return c.json({ ok: true });
});

projectRoutes.delete('/:id/subcontractors/:subId', async (c) => {
  const user = c.get('user');
  const { id, subId } = c.req.param();
  const access = await projectAccess(c.env.DB, user, id);
  requireProjectPerm(access, 'projects.manage_members');
  await c.env.DB.prepare('DELETE FROM project_subcontractors WHERE project_id = ? AND subcontractor_id = ?').bind(id, subId).run();
  return c.json({ ok: true });
});

// --------------------------------------------------------------- Milestones

const milestoneInput = z.object({ name: z.string().min(1).max(200), dueDate: dateStr, completed: z.boolean().optional() });

projectRoutes.post('/:id/milestones', async (c) => {
  const user = c.get('user');
  const id = c.req.param('id');
  const access = await projectAccess(c.env.DB, user, id);
  requireProjectPerm(access, 'projects.edit');
  const input = await body(c, milestoneInput);
  const mid = newId('mst');
  const db = c.env.DB;
  await db.batch([
    db.prepare('INSERT INTO milestones (id, project_id, name, due_date, completed_at) VALUES (?, ?, ?, ?, ?)').bind(mid, id, input.name, input.dueDate, input.completed ? nowIso() : null),
    auditStmt(db, {
      actorId: user.id,
      action: 'milestone.create',
      entityType: 'milestone',
      entityId: mid,
      projectId: id,
      summary: `${user.name} added milestone "${input.name}" due ${input.dueDate}`,
    }),
  ]);
  return c.json({ id: mid }, 201);
});

projectRoutes.patch('/:id/milestones/:mid', async (c) => {
  const user = c.get('user');
  const { id, mid } = c.req.param();
  const access = await projectAccess(c.env.DB, user, id);
  requireProjectPerm(access, 'projects.edit');
  const input = await body(c, milestoneInput.partial());
  const db = c.env.DB;
  const m = await db.prepare('SELECT name, completed_at FROM milestones WHERE id = ? AND project_id = ?').bind(mid, id).first<{ name: string; completed_at: string | null }>();
  if (!m) throw new HttpError(404, 'Milestone not found.');
  await db.batch([
    db
      .prepare('UPDATE milestones SET name = ?, due_date = COALESCE(?, due_date), completed_at = ? WHERE id = ?')
      .bind(
        input.name ?? m.name,
        input.dueDate ?? null,
        input.completed === undefined ? m.completed_at : input.completed ? m.completed_at ?? nowIso() : null,
        mid,
      ),
    auditStmt(db, {
      actorId: user.id,
      action: input.completed ? 'milestone.complete' : 'milestone.update',
      entityType: 'milestone',
      entityId: mid,
      projectId: id,
      summary: input.completed ? `${user.name} completed milestone "${m.name}"` : `${user.name} updated milestone "${input.name ?? m.name}"`,
    }),
  ]);
  return c.json({ ok: true });
});

projectRoutes.delete('/:id/milestones/:mid', async (c) => {
  const user = c.get('user');
  const { id, mid } = c.req.param();
  const access = await projectAccess(c.env.DB, user, id);
  requireProjectPerm(access, 'projects.edit');
  await c.env.DB.prepare('DELETE FROM milestones WHERE id = ? AND project_id = ?').bind(mid, id).run();
  return c.json({ ok: true });
});

// --------------------------------------------------------------- Tasks / schedule

const taskInput = z.object({
  name: z.string().min(1).max(300),
  description: optText(5000),
  assigneeId: z.string().max(64).nullable().optional(),
  parentId: z.string().max(64).nullable().optional(),
  startDate: dateStr.nullable().optional(),
  endDate: dateStr.nullable().optional(),
  actualStart: dateStr.nullable().optional(),
  actualEnd: dateStr.nullable().optional(),
  percentComplete: z.number().min(0).max(100).optional(),
  status: z.enum(['not_started', 'in_progress', 'blocked', 'done']).optional(),
  priority: z.enum(['low', 'normal', 'high', 'critical']).optional(),
  dependsOn: z.array(z.string().max(64)).max(50).optional(),
  sortOrder: z.number().int().optional(),
});

const TASK_COLS: Record<string, string> = {
  name: 'name',
  description: 'description',
  assigneeId: 'assignee_id',
  parentId: 'parent_id',
  startDate: 'start_date',
  endDate: 'end_date',
  actualStart: 'actual_start',
  actualEnd: 'actual_end',
  percentComplete: 'percent_complete',
  status: 'status',
  priority: 'priority',
  dependsOn: 'depends_on',
  sortOrder: 'sort_order',
};

function taskValue(k: string, v: unknown) {
  if (k === 'dependsOn') return JSON.stringify(v ?? []);
  return v ?? null;
}

projectRoutes.get('/:id/tasks', async (c) => {
  const user = c.get('user');
  const id = c.req.param('id');
  await projectAccess(c.env.DB, user, id);
  const rows = await c.env.DB.prepare(
    `SELECT t.*, u.name AS assignee_name FROM tasks t LEFT JOIN users u ON u.id = t.assignee_id
      WHERE t.project_id = ? ORDER BY t.sort_order, t.start_date, t.created_at`,
  )
    .bind(id)
    .all<{ depends_on: string | null }>();
  return c.json({
    items: rows.results.map((t) => ({ ...t, depends_on: t.depends_on ? JSON.parse(t.depends_on) : [] })),
  });
});

projectRoutes.post('/:id/tasks', async (c) => {
  const user = c.get('user');
  const id = c.req.param('id');
  const access = await projectAccess(c.env.DB, user, id);
  requireProjectPerm(access, 'projects.edit');
  const input = await body(c, taskInput);
  if (input.startDate && input.endDate && input.endDate < input.startDate) throw new HttpError(400, 'End date must be on or after the start date.');
  const tid = newId('tsk');
  const cols = ['id', 'project_id', 'created_by'];
  const vals: unknown[] = [tid, id, user.id];
  for (const [k, col] of Object.entries(TASK_COLS)) {
    if (k in input) {
      cols.push(col);
      vals.push(taskValue(k, (input as Record<string, unknown>)[k]));
    }
  }
  if (!('sortOrder' in input)) {
    const max = await c.env.DB.prepare('SELECT COALESCE(MAX(sort_order), 0) AS m FROM tasks WHERE project_id = ?').bind(id).first<{ m: number }>();
    cols.push('sort_order');
    vals.push((max?.m ?? 0) + 10);
  }
  const db = c.env.DB;
  await db.batch([
    db.prepare(`INSERT INTO tasks (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`).bind(...vals),
    auditStmt(db, {
      actorId: user.id,
      action: 'task.create',
      entityType: 'task',
      entityId: tid,
      projectId: id,
      summary: `${user.name} added task "${input.name}"`,
    }),
  ]);
  return c.json({ id: tid }, 201);
});

projectRoutes.patch('/:id/tasks/:tid', async (c) => {
  const user = c.get('user');
  const { id, tid } = c.req.param();
  const access = await projectAccess(c.env.DB, user, id);
  const db = c.env.DB;
  const t = await db.prepare('SELECT name, assignee_id, start_date, end_date FROM tasks WHERE id = ? AND project_id = ?').bind(tid, id).first<{ name: string; assignee_id: string | null; start_date: string | null; end_date: string | null }>();
  if (!t) throw new HttpError(404, 'Task not found.');
  const input = await body(c, taskInput.partial());
  // Assignees may update progress/status of their own task without full edit rights.
  const progressOnly = Object.keys(input).every((k) => ['percentComplete', 'status', 'actualStart', 'actualEnd'].includes(k));
  if (!(progressOnly && t.assignee_id === user.id)) requireProjectPerm(access, 'projects.edit');
  const start = input.startDate !== undefined ? input.startDate : t.start_date;
  const end = input.endDate !== undefined ? input.endDate : t.end_date;
  if (start && end && end < start) throw new HttpError(400, 'End date must be on or after the start date.');
  const sets: string[] = [];
  const binds: unknown[] = [];
  for (const [k, col] of Object.entries(TASK_COLS)) {
    if (k in input) {
      sets.push(`${col} = ?`);
      binds.push(taskValue(k, (input as Record<string, unknown>)[k]));
    }
  }
  if (input.status === 'done' && !('percentComplete' in input)) sets.push('percent_complete = 100');
  if (!sets.length) return c.json({ ok: true });
  sets.push('updated_at = ?');
  binds.push(nowIso());
  await db.batch([
    db.prepare(`UPDATE tasks SET ${sets.join(', ')} WHERE id = ?`).bind(...binds, tid),
    auditStmt(db, {
      actorId: user.id,
      action: input.status === 'done' ? 'task.complete' : 'task.update',
      entityType: 'task',
      entityId: tid,
      projectId: id,
      summary: input.status === 'done' ? `${user.name} completed task "${t.name}"` : `${user.name} updated task "${input.name ?? t.name}"`,
    }),
  ]);
  return c.json({ ok: true });
});

projectRoutes.delete('/:id/tasks/:tid', async (c) => {
  const user = c.get('user');
  const { id, tid } = c.req.param();
  const access = await projectAccess(c.env.DB, user, id);
  requireProjectPerm(access, 'projects.edit');
  const db = c.env.DB;
  const t = await db.prepare('SELECT name FROM tasks WHERE id = ? AND project_id = ?').bind(tid, id).first<{ name: string }>();
  if (!t) throw new HttpError(404, 'Task not found.');
  await db.batch([
    db.prepare('DELETE FROM tasks WHERE id = ?').bind(tid),
    auditStmt(db, { actorId: user.id, action: 'task.delete', entityType: 'task', entityId: tid, projectId: id, summary: `${user.name} deleted task "${t.name}"` }),
  ]);
  return c.json({ ok: true });
});

// --------------------------------------------------------------- Activity

projectRoutes.get('/:id/activity', async (c) => {
  const user = c.get('user');
  const id = c.req.param('id');
  await projectAccess(c.env.DB, user, id);
  const limit = clampInt(c.req.query('limit'), 1, 100, 30);
  const rows = await c.env.DB.prepare(
    `SELECT a.id, a.summary, a.action, a.entity_type, a.entity_id, a.created_at, u.name AS actor_name
       FROM audit_log a LEFT JOIN users u ON u.id = a.actor_id WHERE a.project_id = ? ORDER BY a.created_at DESC LIMIT ?`,
  )
    .bind(id, limit)
    .all();
  return c.json({ items: rows.results });
});

// --------------------------------------------------------------- Cover photo

projectRoutes.put('/:id/cover', async (c) => {
  const user = c.get('user');
  const id = c.req.param('id');
  const access = await projectAccess(c.env.DB, user, id);
  requireProjectPerm(access, 'projects.edit');
  const { fileId } = await body(c, z.object({ fileId: z.string().max(64).nullable() }));
  if (fileId) {
    const f = await c.env.DB.prepare("SELECT uploaded_by, status, project_id FROM files WHERE id = ? AND purpose = 'cover'").bind(fileId).first<{ uploaded_by: string; status: string; project_id: string | null }>();
    if (!f || f.status !== 'ready' || f.uploaded_by !== user.id || f.project_id !== id) throw new HttpError(400, 'Upload the photo first.');
  }
  await c.env.DB.prepare('UPDATE projects SET cover_photo_key = ?, updated_at = ? WHERE id = ?').bind(fileId, nowIso(), id).run();
  return c.json({ ok: true });
});

projectRoutes.get('/:id/cover', async (c) => {
  const user = c.get('user');
  const id = c.req.param('id');
  await projectAccess(c.env.DB, user, id);
  const f = await c.env.DB.prepare('SELECT f.storage_key, f.thumb_key, f.content_type FROM projects p JOIN files f ON f.id = p.cover_photo_key WHERE p.id = ?')
    .bind(id)
    .first<{ storage_key: string; thumb_key: string | null; content_type: string }>();
  if (!f) throw new HttpError(404, 'No cover photo.');
  return serveObject(c.env, f.storage_key, c.req.raw, { filename: 'cover', contentType: f.content_type, disposition: 'inline', cacheSeconds: 3600 });
});

// ---- Outside contacts -----------------------------------------------------------------------

const CONTACT_ROLES = ['owner', 'architect', 'engineer', 'inspector', 'supplier', 'consultant', 'utility', 'other'] as const;
const phoneText = z.string().trim().max(40).regex(/^[0-9+().\-\s x ext]*$/i, 'Phone numbers may contain digits, spaces, + ( ) - and ext').nullable().optional();
const contactInput = z.object({
  name: z.string().trim().min(1).max(120),
  company: z.string().trim().max(160).nullable().optional(),
  role: z.enum(CONTACT_ROLES).default('other'),
  email: z.string().trim().max(200).email('Enter a valid email address').nullable().optional().or(z.literal('').transform(() => null)),
  phone: phoneText,
  mobile: phoneText,
  notes: z.string().trim().max(1000).nullable().optional(),
});

async function contactAccess(c: Context<AppEnv>, write: boolean) {
  const user = c.get('user');
  const id = c.req.param('id')!;
  const access = await projectAccess(c.env.DB, user, id);
  if (user.isSubcontractor) throw new HttpError(403, 'Project contacts are not available to subcontractor accounts.', 'forbidden');
  if (write) requireProjectPerm(access, 'projects.edit');
  return { user, id };
}

projectRoutes.get('/:id/contacts', async (c) => {
  const { id } = await contactAccess(c, false);
  const rows = await c.env.DB.prepare('SELECT id, name, company, role, email, phone, mobile, notes, is_demo FROM project_contacts WHERE project_id = ? ORDER BY name').bind(id).all();
  return c.json({ items: rows.results });
});

projectRoutes.post('/:id/contacts', async (c) => {
  const { user, id } = await contactAccess(c, true);
  const input = await body(c, contactInput);
  const cid = newId('pct');
  const now = nowIso();
  const db = c.env.DB;
  await db.batch([
    db
      .prepare('INSERT INTO project_contacts (id, project_id, name, company, role, email, phone, mobile, notes, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(cid, id, input.name, input.company || null, input.role, input.email || null, input.phone || null, input.mobile || null, input.notes || null, user.id, now, now),
    auditStmt(db, { actorId: user.id, action: 'contact.create', entityType: 'project_contact', entityId: cid, projectId: id, summary: `${user.name} added contact ${input.name}` }),
  ]);
  return c.json({ id: cid }, 201);
});

projectRoutes.patch('/:id/contacts/:cid', async (c) => {
  const { user, id } = await contactAccess(c, true);
  const cid = c.req.param('cid');
  const input = await body(c, contactInput);
  const db = c.env.DB;
  const r = await db
    .prepare('UPDATE project_contacts SET name = ?, company = ?, role = ?, email = ?, phone = ?, mobile = ?, notes = ?, updated_at = ? WHERE id = ? AND project_id = ?')
    .bind(input.name, input.company || null, input.role, input.email || null, input.phone || null, input.mobile || null, input.notes || null, nowIso(), cid, id)
    .run();
  if (!r.meta.changes) throw new HttpError(404, 'Contact not found.', 'not_found');
  await auditStmt(db, { actorId: user.id, action: 'contact.update', entityType: 'project_contact', entityId: cid, projectId: id, summary: `${user.name} updated contact ${input.name}` }).run();
  return c.json({ ok: true });
});

projectRoutes.delete('/:id/contacts/:cid', async (c) => {
  const { user, id } = await contactAccess(c, true);
  const cid = c.req.param('cid');
  const db = c.env.DB;
  const row = await db.prepare('SELECT name FROM project_contacts WHERE id = ? AND project_id = ?').bind(cid, id).first<{ name: string }>();
  if (!row) throw new HttpError(404, 'Contact not found.', 'not_found');
  await db.batch([
    db.prepare('DELETE FROM project_contacts WHERE id = ?').bind(cid),
    auditStmt(db, { actorId: user.id, action: 'contact.delete', entityType: 'project_contact', entityId: cid, projectId: id, summary: `${user.name} removed contact ${row.name}` }),
  ]);
  return c.json({ ok: true });
});
