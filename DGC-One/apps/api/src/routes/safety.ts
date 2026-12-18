import { INCIDENT_KINDS, INSPECTION_TEMPLATES, SEVERITIES } from '@dgc/shared';
import { Hono } from 'hono';
import type { AppEnv, AuthUser, Env } from '../env';
import { auditStmt, notifyStmt } from '../lib/audit';
import { has, projectAccess, usersWithPermission, visibleProjectsClause, type ProjectAccess } from '../lib/authz';
import { getSetting } from '../lib/settings';
import { HttpError, clientIp, localDate, newId, nowIso, parseJson } from '../lib/util';
import { body, dateStr, optText, z } from '../lib/validate';

/**
 * Safety: inspections, incidents / near misses / hazard observations,
 * corrective actions and toolbox talks.
 *
 *  - safety.view            see safety records on visible projects
 *  - safety.submit          submit inspections, incidents, near misses, toolbox talks
 *  - safety.manage          investigate and close incidents, assign and verify corrective actions
 *  - safety.view_sensitive  see injured person, injury details, treatment, witnesses,
 *                           and who filed an anonymous report
 *
 * Users who can submit but not view (subcontractors) see only what they filed.
 * Sensitive fields are removed on the server; they never reach other browsers.
 */
export const safetyRoutes = new Hono<AppEnv>();

const KINDS = Object.keys(INCIDENT_KINDS) as [string, ...string[]];
const SEV = Object.keys(SEVERITIES) as [string, ...string[]];
const TEMPLATE_KEYS = ['custom', ...INSPECTION_TEMPLATES.map((t) => t.key)] as [string, ...string[]];

const can = (a: ProjectAccess, p: Parameters<typeof has>[1]) => a.permissions.has(p);

interface IncidentRow {
  id: string;
  project_id: string;
  number: number;
  kind: string;
  severity: string;
  status: string;
  reported_by: string | null;
  anonymous: number;
  [k: string]: unknown;
}

const SENSITIVE = ['injured_name', 'injury_details', 'treatment', 'witnesses', 'recordable'] as const;

/** Remove restricted incident fields for users who may not see them. */
function redactIncident<T extends IncidentRow>(r: T, user: AuthUser, sensitive: boolean): T & { restricted: boolean } {
  const own = r.reported_by === user.id;
  const out: Record<string, unknown> = { ...r, restricted: !(sensitive || own) };
  if (!(sensitive || own)) for (const k of SENSITIVE) delete out[k];
  if (r.anonymous && !sensitive && !own) {
    out.reported_by = null;
    out.reported_by_name = 'Anonymous';
  }
  return out as T & { restricted: boolean };
}

async function projectNotifyList(env: Env, projectId: string, exclude: string, severe: boolean) {
  const managers = await env.DB.prepare(
    `SELECT m.user_id FROM project_members m JOIN users u ON u.id = m.user_id
      WHERE m.project_id = ? AND u.status = 'active' AND m.user_id != ? AND m.project_role IN ('project_manager','superintendent')`,
  )
    .bind(projectId, exclude)
    .all<{ user_id: string }>();
  const ids = new Set(managers.results.map((m) => m.user_id));
  if (severe) for (const u of await usersWithPermission(env.DB, 'safety.view_sensitive', exclude)) ids.add(u);
  return [...ids];
}

/** Visible projects for safety lists, with company-level permission (project roles do not grant safety rights). */
function scope(user: AuthUser, projectId?: string) {
  const vis = visibleProjectsClause(user);
  const where = [vis.sql];
  const binds = [...vis.binds];
  if (projectId) {
    where.push('p.id = ?');
    binds.push(projectId);
  }
  return { sql: where.join(' AND '), binds };
}

// ---------------------------------------------------------------- Overview

safetyRoutes.get('/', async (c) => {
  const user = c.get('user');
  const viewAll = has(user, 'safety.view');
  if (!viewAll && !has(user, 'safety.submit')) throw new HttpError(403, 'You do not have permission to view safety records.', 'forbidden');
  const projectId = c.req.query('projectId') || undefined;
  if (projectId) await projectAccess(c.env.DB, user, projectId);
  const s = scope(user, projectId);
  const sensitive = has(user, 'safety.view_sensitive');
  const mineOnly = viewAll ? '' : 'AND x.reported_by = ?';
  const mineBind = viewAll ? [] : [user.id];
  const db = c.env.DB;
  const [incidents, actions, inspections, talks] = await db.batch([
    db.prepare(
      `SELECT x.id, x.number, x.project_id, p.name AS project_name, x.kind, x.severity, x.occurred_at, x.location, x.description, x.status,
              x.reported_by, x.anonymous, u.name AS reported_by_name, x.recordable, x.injured_name, x.injury_details, x.treatment, x.witnesses,
              (SELECT COUNT(*) FROM safety_actions a WHERE a.source_type = 'incident' AND a.source_id = x.id AND a.deleted_at IS NULL AND a.status = 'open') AS open_actions
         FROM safety_incidents x JOIN projects p ON p.id = x.project_id LEFT JOIN users u ON u.id = x.reported_by
        WHERE x.deleted_at IS NULL AND ${s.sql} ${mineOnly} ORDER BY x.occurred_at DESC LIMIT 200`,
    ).bind(...s.binds, ...mineBind),
    viewAll
      ? db.prepare(
          `SELECT a.*, p.name AS project_name, u.name AS assignee_name FROM safety_actions a JOIN projects p ON p.id = a.project_id LEFT JOIN users u ON u.id = a.assignee_id
            WHERE a.deleted_at IS NULL AND (a.status != 'verified' OR a.verified_at >= datetime('now', '-30 days')) AND ${s.sql}
            ORDER BY a.status = 'open' DESC, a.due_date IS NULL, a.due_date LIMIT 300`,
        ).bind(...s.binds)
      : db.prepare(
          `SELECT a.*, p.name AS project_name, u.name AS assignee_name FROM safety_actions a JOIN projects p ON p.id = a.project_id LEFT JOIN users u ON u.id = a.assignee_id
            WHERE a.deleted_at IS NULL AND a.assignee_id = ? AND ${s.sql} ORDER BY a.status = 'open' DESC, a.due_date LIMIT 100`,
        ).bind(user.id, ...s.binds),
    db.prepare(
      `SELECT x.id, x.project_id, p.name AS project_name, x.template, x.title, x.inspected_on, x.passed, x.failed, u.name AS inspector_name
         FROM safety_inspections x JOIN projects p ON p.id = x.project_id LEFT JOIN users u ON u.id = x.inspector_id
        WHERE x.deleted_at IS NULL AND ${s.sql} ${viewAll ? '' : 'AND x.inspector_id = ?'} ORDER BY x.inspected_on DESC, x.created_at DESC LIMIT 200`,
    ).bind(...s.binds, ...mineBind),
    db.prepare(
      `SELECT x.id, x.project_id, p.name AS project_name, x.held_on, x.topic, u.name AS presenter_name, json_array_length(x.attendees) AS attendee_count, x.created_by
         FROM toolbox_talks x JOIN projects p ON p.id = x.project_id LEFT JOIN users u ON u.id = x.presenter_id
        WHERE x.deleted_at IS NULL AND ${s.sql} ${viewAll ? '' : 'AND x.created_by = ?'} ORDER BY x.held_on DESC LIMIT 200`,
    ).bind(...s.binds, ...mineBind),
  ]);
  return c.json({
    incidents: (incidents.results as IncidentRow[]).map((r) => redactIncident(r, user, sensitive)),
    actions: actions.results,
    inspections: inspections.results,
    talks: talks.results,
    today: localDate(await getSetting(db, 'company.timezone')),
    canView: viewAll,
    canSubmit: has(user, 'safety.submit'),
    canManage: has(user, 'safety.manage') && !user.isSubcontractor,
    canSensitive: sensitive,
  });
});

// ---------------------------------------------------------------- Inspections

safetyRoutes.post('/inspections', async (c) => {
  const user = c.get('user');
  const input = await body(
    c,
    z.object({
      projectId: z.string().max(64),
      template: z.enum(TEMPLATE_KEYS),
      title: z.string().trim().min(1).max(200).optional(),
      inspectedOn: dateStr,
      items: z.array(z.object({ label: z.string().trim().min(1).max(300), result: z.enum(['pass', 'fail', 'na']), note: optText(1000) })).min(1).max(100),
      notes: optText(5000),
      actions: z.array(z.object({ itemIndex: z.number().int().min(0), title: z.string().trim().min(1).max(300), assigneeId: z.string().max(64).nullable().optional(), dueDate: dateStr.nullable().optional() })).max(100).optional(),
    }),
  );
  const access = await projectAccess(c.env.DB, user, input.projectId);
  if (!can(access, 'safety.submit')) throw new HttpError(403, 'You do not have permission to submit inspections.', 'forbidden');
  const today = localDate(await getSetting(c.env.DB, 'company.timezone'));
  if (input.inspectedOn > today) throw new HttpError(400, 'The inspection date is in the future.', 'validation');
  for (const [i, it] of input.items.entries()) if (it.result === 'fail' && !it.note) throw new HttpError(400, `Item ${i + 1}: describe what failed.`, 'validation');
  const actions = input.actions ?? [];
  for (const a of actions) {
    if (input.items[a.itemIndex]?.result !== 'fail') throw new HttpError(400, 'Corrective actions must be linked to a failed item.', 'validation');
    if (a.assigneeId && !can(access, 'safety.manage')) throw new HttpError(403, 'Only safety managers can assign corrective actions.', 'forbidden');
  }
  await checkAssignees(c.env, access.projectId, actions.map((a) => a.assigneeId));
  const tpl = INSPECTION_TEMPLATES.find((t) => t.key === input.template);
  const id = newId('sin');
  const now = nowIso();
  const passed = input.items.filter((i) => i.result === 'pass').length;
  const failed = input.items.filter((i) => i.result === 'fail').length;
  const stmts: D1PreparedStatement[] = [
    c.env.DB.prepare('INSERT INTO safety_inspections (id, project_id, template, title, inspected_on, inspector_id, items, passed, failed, notes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').bind(
      id, access.projectId, input.template, input.title ?? tpl?.title ?? 'Inspection', input.inspectedOn, user.id, JSON.stringify(input.items), passed, failed, input.notes ?? null, now,
    ),
  ];
  for (const a of actions) stmts.push(...newActionStmts(c.env, user, access.projectId, { ...a, details: input.items[a.itemIndex].note ?? null, sourceType: 'inspection', sourceId: id }));
  await c.env.DB.batch(stmts);
  return c.json({ id, passed, failed }, 201);
});

safetyRoutes.get('/inspections/:id', async (c) => {
  const user = c.get('user');
  const x = await c.env.DB.prepare(
    `SELECT x.*, p.name AS project_name, u.name AS inspector_name FROM safety_inspections x JOIN projects p ON p.id = x.project_id LEFT JOIN users u ON u.id = x.inspector_id
      WHERE x.id = ? AND x.deleted_at IS NULL`,
  )
    .bind(c.req.param('id'))
    .first<{ id: string; project_id: string; inspector_id: string; items: string }>();
  if (!x) throw new HttpError(404, 'Inspection not found.', 'not_found');
  const access = await projectAccess(c.env.DB, user, x.project_id);
  if (!can(access, 'safety.view') && x.inspector_id !== user.id) throw new HttpError(404, 'Inspection not found.', 'not_found');
  const actions = await c.env.DB.prepare("SELECT a.*, u.name AS assignee_name FROM safety_actions a LEFT JOIN users u ON u.id = a.assignee_id WHERE a.source_type = 'inspection' AND a.source_id = ? AND a.deleted_at IS NULL")
    .bind(x.id)
    .all();
  return c.json({ inspection: { ...x, items: parseJson(x.items, []) }, actions: actions.results, canManage: can(access, 'safety.manage') && !user.isSubcontractor });
});

safetyRoutes.delete('/inspections/:id', async (c) => {
  const user = c.get('user');
  const x = await c.env.DB.prepare('SELECT id, project_id, title FROM safety_inspections WHERE id = ? AND deleted_at IS NULL').bind(c.req.param('id')).first<{ id: string; project_id: string; title: string }>();
  if (!x) throw new HttpError(404, 'Inspection not found.', 'not_found');
  const access = await projectAccess(c.env.DB, user, x.project_id);
  if (!can(access, 'safety.manage') || user.isSubcontractor) throw new HttpError(403, 'Only safety managers can delete inspections.', 'forbidden');
  await c.env.DB.batch([
    c.env.DB.prepare('UPDATE safety_inspections SET deleted_at = ? WHERE id = ?').bind(nowIso(), x.id),
    auditStmt(c.env.DB, { actorId: user.id, action: 'safety.inspection_delete', entityType: 'safety_inspection', entityId: x.id, projectId: x.project_id, summary: `${user.name} deleted inspection "${x.title}"`, ip: clientIp(c.req.raw) }),
  ]);
  return c.json({ ok: true });
});

// ---------------------------------------------------------------- Incidents

const incidentSchema = z.object({
  projectId: z.string().max(64),
  kind: z.enum(KINDS),
  severity: z.enum(SEV),
  occurredAt: z.string().datetime({ offset: true }),
  location: optText(300),
  description: z.string().trim().min(5).max(10000),
  immediateAction: optText(5000),
  injuredName: optText(200),
  injuryDetails: optText(5000),
  treatment: z.enum(['none', 'first_aid', 'medical', 'lost_time', 'fatality']).nullable().optional(),
  witnesses: optText(2000),
  recordable: z.boolean().optional(),
  anonymous: z.boolean().optional(),
});

safetyRoutes.post('/incidents', async (c) => {
  const user = c.get('user');
  const input = await body(c, incidentSchema);
  const access = await projectAccess(c.env.DB, user, input.projectId);
  if (!can(access, 'safety.submit')) throw new HttpError(403, 'You do not have permission to report incidents.', 'forbidden');
  if (Date.parse(input.occurredAt) > Date.now() + 5 * 60_000) throw new HttpError(400, 'The time is in the future.', 'validation');
  if (input.kind !== 'incident' && (input.injuredName || input.injuryDetails || (input.treatment && input.treatment !== 'none'))) {
    throw new HttpError(400, 'Injury details belong on an incident report, not a near miss or hazard.', 'validation');
  }
  // Anonymous filing is for near misses and hazards, so people report freely; injuries need a named reporter.
  if (input.anonymous && input.kind === 'incident') throw new HttpError(400, 'Incidents with injuries cannot be filed anonymously.', 'validation');
  const id = newId('sic');
  const now = nowIso();
  const db = c.env.DB;
  const res = await db
    .prepare(
      `INSERT INTO safety_incidents (id, number, project_id, kind, severity, occurred_at, location, description, immediate_action, injured_name, injury_details, treatment, witnesses, recordable, anonymous, reported_by, created_at, updated_at)
       SELECT ?, COALESCE(MAX(number), 0) + 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? FROM safety_incidents RETURNING number`,
    )
    .bind(
      id, access.projectId, input.kind, input.severity, new Date(input.occurredAt).toISOString(), input.location ?? null, input.description, input.immediateAction ?? null,
      input.injuredName ?? null, input.injuryDetails ?? null, input.treatment ?? null, input.witnesses ?? null, input.recordable ? 1 : 0, input.anonymous ? 1 : 0, user.id, now, now,
    )
    .first<{ number: number }>();
  const severe = input.severity === 'high' || input.severity === 'critical' || input.kind === 'incident';
  const proj = await db.prepare('SELECT name FROM projects WHERE id = ?').bind(access.projectId).first<{ name: string }>();
  const label = INCIDENT_KINDS[input.kind as keyof typeof INCIDENT_KINDS];
  const stmts: D1PreparedStatement[] = (await projectNotifyList(c.env, access.projectId, user.id, severe)).map((u) =>
    notifyStmt(db, u, {
      type: 'safety.incident',
      title: `${SEVERITIES[input.severity as keyof typeof SEVERITIES]} ${label.toLowerCase()} #${res?.number} — ${proj?.name ?? ''}`,
      body: input.description.slice(0, 300),
      link: `/safety/incidents/${id}`,
    }),
  );
  stmts.push(
    auditStmt(db, {
      actorId: input.anonymous ? null : user.id,
      action: 'safety.incident_report',
      entityType: 'safety_incident',
      entityId: id,
      projectId: access.projectId,
      summary: `${input.anonymous ? 'An anonymous' : user.name + ' filed a'} ${label.toLowerCase()} report #${res?.number}`,
    }),
  );
  await db.batch(stmts);
  return c.json({ id, number: res?.number }, 201);
});

async function loadIncident(env: Env, user: AuthUser, id: string) {
  const r = await env.DB.prepare(
    `SELECT x.*, p.name AS project_name, u.name AS reported_by_name, cu.name AS closed_by_name FROM safety_incidents x JOIN projects p ON p.id = x.project_id
       LEFT JOIN users u ON u.id = x.reported_by LEFT JOIN users cu ON cu.id = x.closed_by WHERE x.id = ? AND x.deleted_at IS NULL`,
  )
    .bind(id)
    .first<IncidentRow>();
  if (!r) throw new HttpError(404, 'Report not found.', 'not_found');
  const access = await projectAccess(env.DB, user, r.project_id);
  if (!can(access, 'safety.view') && r.reported_by !== user.id) throw new HttpError(404, 'Report not found.', 'not_found');
  return { r, access };
}

safetyRoutes.get('/incidents/:id', async (c) => {
  const user = c.get('user');
  const { r, access } = await loadIncident(c.env, user, c.req.param('id'));
  const sensitive = can(access, 'safety.view_sensitive');
  if (sensitive && r.reported_by !== user.id && (r.injured_name || r.injury_details)) {
    await auditStmt(c.env.DB, { actorId: user.id, action: 'safety.view_sensitive', entityType: 'safety_incident', entityId: r.id, projectId: r.project_id, summary: `${user.name} viewed restricted details of report #${r.number}`, ip: clientIp(c.req.raw) }).run();
  }
  const actions = await c.env.DB.prepare("SELECT a.*, u.name AS assignee_name FROM safety_actions a LEFT JOIN users u ON u.id = a.assignee_id WHERE a.source_type = 'incident' AND a.source_id = ? AND a.deleted_at IS NULL ORDER BY a.created_at")
    .bind(r.id)
    .all();
  return c.json({
    incident: redactIncident(r, user, sensitive),
    actions: can(access, 'safety.view') ? actions.results : [],
    canManage: can(access, 'safety.manage') && !user.isSubcontractor,
    canSensitive: sensitive,
  });
});

safetyRoutes.patch('/incidents/:id', async (c) => {
  const user = c.get('user');
  const { r, access } = await loadIncident(c.env, user, c.req.param('id'));
  if (!can(access, 'safety.manage') || user.isSubcontractor) throw new HttpError(403, 'Only safety managers can update reports.', 'forbidden');
  const input = await body(
    c,
    z.object({
      status: z.enum(['open', 'investigating', 'closed']).optional(),
      severity: z.enum(SEV).optional(),
      rootCause: optText(5000),
      location: optText(300),
      immediateAction: optText(5000),
      injuredName: optText(200),
      injuryDetails: optText(5000),
      treatment: z.enum(['none', 'first_aid', 'medical', 'lost_time', 'fatality']).nullable().optional(),
      witnesses: optText(2000),
      recordable: z.boolean().optional(),
    }),
  );
  const touchesSensitive = ['injuredName', 'injuryDetails', 'treatment', 'witnesses', 'recordable'].some((k) => (input as Record<string, unknown>)[k] !== undefined);
  if (touchesSensitive && !can(access, 'safety.view_sensitive')) throw new HttpError(403, 'You do not have permission to edit restricted details.', 'forbidden');
  if (input.status === 'closed' && r.status !== 'closed') {
    const open = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM safety_actions WHERE source_type = 'incident' AND source_id = ? AND status = 'open' AND deleted_at IS NULL").bind(r.id).first<{ n: number }>();
    if (open?.n) throw new HttpError(409, `Finish the ${open.n} open corrective action${open.n === 1 ? '' : 's'} first.`, 'conflict');
    const rc = input.rootCause ?? (r.root_cause as string | null);
    if (!rc?.trim()) throw new HttpError(400, 'Record the root cause before closing.', 'validation');
  }
  const map: Record<string, string> = { severity: 'severity', rootCause: 'root_cause', location: 'location', immediateAction: 'immediate_action', injuredName: 'injured_name', injuryDetails: 'injury_details', treatment: 'treatment', witnesses: 'witnesses' };
  const sets: string[] = ['updated_at = ?'];
  const now = nowIso();
  const vals: unknown[] = [now];
  for (const [k, col] of Object.entries(map)) {
    const v = (input as Record<string, unknown>)[k];
    if (v !== undefined) {
      sets.push(`${col} = ?`);
      vals.push(v);
    }
  }
  if (input.recordable !== undefined) {
    sets.push('recordable = ?');
    vals.push(input.recordable ? 1 : 0);
  }
  if (input.status && input.status !== r.status) {
    sets.push('status = ?');
    vals.push(input.status);
    if (input.status === 'closed') sets.push('closed_by = ?', 'closed_at = ?'), vals.push(user.id, now);
    else sets.push('closed_by = NULL', 'closed_at = NULL');
  }
  await c.env.DB.batch([
    c.env.DB.prepare(`UPDATE safety_incidents SET ${sets.join(', ')} WHERE id = ?`).bind(...vals, r.id),
    auditStmt(c.env.DB, { actorId: user.id, action: 'safety.incident_update', entityType: 'safety_incident', entityId: r.id, projectId: r.project_id, summary: `${user.name} updated report #${r.number}${input.status ? ` (${input.status})` : ''}`, details: Object.keys(input), ip: clientIp(c.req.raw) }),
  ]);
  return c.json({ ok: true });
});

// ---------------------------------------------------------------- Corrective actions

async function checkAssignees(env: Env, projectId: string, ids: (string | null | undefined)[]) {
  for (const id of new Set(ids.filter(Boolean) as string[])) {
    const ok = await env.DB.prepare(
      `SELECT 1 FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = ? AND u.status = 'active'
         AND (r.key != 'subcontractor' OR u.id IN (SELECT user_id FROM project_members WHERE project_id = ?))`,
    )
      .bind(id, projectId)
      .first();
    if (!ok) throw new HttpError(400, 'Unknown assignee.', 'validation');
  }
}

function newActionStmts(
  env: Env,
  user: AuthUser,
  projectId: string,
  a: { title: string; details?: string | null; assigneeId?: string | null; dueDate?: string | null; sourceType?: string | null; sourceId?: string | null },
) {
  const id = newId('sac');
  const now = nowIso();
  const stmts = [
    env.DB.prepare('INSERT INTO safety_actions (id, project_id, source_type, source_id, title, details, assignee_id, due_date, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').bind(
      id, projectId, a.sourceType ?? null, a.sourceId ?? null, a.title, a.details ?? null, a.assigneeId ?? null, a.dueDate ?? null, user.id, now, now,
    ),
  ];
  if (a.assigneeId && a.assigneeId !== user.id) {
    stmts.push(notifyStmt(env.DB, a.assigneeId, { type: 'safety.action', title: `Safety corrective action: ${a.title}`, body: a.dueDate ? `Due ${a.dueDate}` : undefined, link: '/safety?tab=actions' }));
  }
  return stmts;
}

safetyRoutes.post('/actions', async (c) => {
  const user = c.get('user');
  const input = await body(
    c,
    z.object({
      projectId: z.string().max(64),
      title: z.string().trim().min(1).max(300),
      details: optText(5000),
      assigneeId: z.string().max(64).nullable().optional(),
      dueDate: dateStr.nullable().optional(),
      sourceType: z.enum(['inspection', 'incident']).nullable().optional(),
      sourceId: z.string().max(64).nullable().optional(),
    }),
  );
  const access = await projectAccess(c.env.DB, user, input.projectId);
  if (!can(access, 'safety.manage') || user.isSubcontractor) throw new HttpError(403, 'Only safety managers can create corrective actions.', 'forbidden');
  if (input.sourceType) {
    const table = input.sourceType === 'inspection' ? 'safety_inspections' : 'safety_incidents';
    const src = await c.env.DB.prepare(`SELECT project_id FROM ${table} WHERE id = ? AND deleted_at IS NULL`).bind(input.sourceId ?? '').first<{ project_id: string }>();
    if (!src || src.project_id !== input.projectId) throw new HttpError(400, 'The linked record is not on this project.', 'validation');
  }
  await checkAssignees(c.env, input.projectId, [input.assigneeId]);
  const stmts = newActionStmts(c.env, user, input.projectId, input);
  await c.env.DB.batch(stmts);
  return c.json({ ok: true }, 201);
});

safetyRoutes.patch('/actions/:id', async (c) => {
  const user = c.get('user');
  const a = await c.env.DB.prepare('SELECT * FROM safety_actions WHERE id = ? AND deleted_at IS NULL').bind(c.req.param('id')).first<{
    id: string; project_id: string; title: string; assignee_id: string | null; status: string; created_by: string; completed_by: string | null;
  }>();
  if (!a) throw new HttpError(404, 'Action not found.', 'not_found');
  const access = await projectAccess(c.env.DB, user, a.project_id);
  const manager = can(access, 'safety.manage') && !user.isSubcontractor;
  if (!manager && a.assignee_id !== user.id) throw new HttpError(404, 'Action not found.', 'not_found');
  const input = await body(
    c,
    z.object({
      status: z.enum(['open', 'done', 'verified']).optional(),
      note: optText(2000),
      title: z.string().trim().min(1).max(300).optional(),
      details: optText(5000),
      assigneeId: z.string().max(64).nullable().optional(),
      dueDate: dateStr.nullable().optional(),
    }),
  );
  const editing = input.title !== undefined || input.details !== undefined || input.assigneeId !== undefined || input.dueDate !== undefined;
  if (editing && !manager) throw new HttpError(403, 'Only safety managers can change the action.', 'forbidden');
  const now = nowIso();
  const sets: string[] = ['updated_at = ?'];
  const vals: unknown[] = [now];
  const stmts: D1PreparedStatement[] = [];
  if (editing) {
    if (input.assigneeId !== undefined) await checkAssignees(c.env, a.project_id, [input.assigneeId]);
    for (const [k, col] of Object.entries({ title: 'title', details: 'details', assigneeId: 'assignee_id', dueDate: 'due_date' })) {
      const v = (input as Record<string, unknown>)[k];
      if (v !== undefined) sets.push(`${col} = ?`), vals.push(v);
    }
    if (input.assigneeId && input.assigneeId !== a.assignee_id && input.assigneeId !== user.id) {
      stmts.push(notifyStmt(c.env.DB, input.assigneeId, { type: 'safety.action', title: `Safety corrective action: ${input.title ?? a.title}`, link: '/safety?tab=actions' }));
    }
  }
  if (input.status && input.status !== a.status) {
    if (input.status === 'done') {
      if (a.status !== 'open') throw new HttpError(409, 'Only open actions can be marked done.', 'conflict');
      if (!input.note) throw new HttpError(400, 'Describe what was done.', 'validation');
      sets.push("status = 'done'", 'completed_by = ?', 'completed_at = ?', 'completion_note = ?');
      vals.push(user.id, now, input.note);
      if (a.created_by !== user.id) stmts.push(notifyStmt(c.env.DB, a.created_by, { type: 'safety.action', title: `Corrective action done: ${a.title}`, body: `${user.name}: ${input.note}`, link: '/safety?tab=actions' }));
    } else if (input.status === 'verified') {
      if (!manager) throw new HttpError(403, 'Only safety managers can verify actions.', 'forbidden');
      if (a.status !== 'done') throw new HttpError(409, 'Mark the action done before verifying it.', 'conflict');
      sets.push("status = 'verified'", 'verified_by = ?', 'verified_at = ?');
      vals.push(user.id, now);
    } else {
      if (!manager) throw new HttpError(403, 'Only safety managers can reopen actions.', 'forbidden');
      sets.push("status = 'open'", 'completed_by = NULL', 'completed_at = NULL', 'verified_by = NULL', 'verified_at = NULL');
      if (a.assignee_id && a.assignee_id !== user.id) stmts.push(notifyStmt(c.env.DB, a.assignee_id, { type: 'safety.action', title: `Corrective action reopened: ${a.title}`, body: input.note ?? undefined, link: '/safety?tab=actions' }));
    }
  }
  await c.env.DB.batch([c.env.DB.prepare(`UPDATE safety_actions SET ${sets.join(', ')} WHERE id = ?`).bind(...vals, a.id), ...stmts]);
  return c.json({ ok: true });
});

// ---------------------------------------------------------------- Toolbox talks

safetyRoutes.post('/toolbox', async (c) => {
  const user = c.get('user');
  const input = await body(
    c,
    z.object({
      projectId: z.string().max(64),
      heldOn: dateStr,
      topic: z.string().trim().min(1).max(300),
      presenterId: z.string().max(64).nullable().optional(),
      notes: optText(10000),
      attendees: z.array(z.object({ userId: z.string().max(64).nullable().optional(), name: z.string().trim().min(1).max(200) })).min(1).max(300),
    }),
  );
  const access = await projectAccess(c.env.DB, user, input.projectId);
  if (!can(access, 'safety.submit') || user.isSubcontractor) throw new HttpError(403, 'You do not have permission to record toolbox talks.', 'forbidden');
  await checkAssignees(c.env, input.projectId, [input.presenterId, ...input.attendees.map((a) => a.userId)]);
  const id = newId('tbt');
  await c.env.DB.prepare('INSERT INTO toolbox_talks (id, project_id, held_on, topic, presenter_id, notes, attendees, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(id, input.projectId, input.heldOn, input.topic, input.presenterId ?? user.id, input.notes ?? null, JSON.stringify(input.attendees), user.id, nowIso())
    .run();
  return c.json({ id }, 201);
});

safetyRoutes.get('/toolbox/:id', async (c) => {
  const user = c.get('user');
  const t = await c.env.DB.prepare(
    `SELECT t.*, p.name AS project_name, u.name AS presenter_name FROM toolbox_talks t JOIN projects p ON p.id = t.project_id LEFT JOIN users u ON u.id = t.presenter_id WHERE t.id = ? AND t.deleted_at IS NULL`,
  )
    .bind(c.req.param('id'))
    .first<{ id: string; project_id: string; created_by: string; attendees: string }>();
  if (!t) throw new HttpError(404, 'Toolbox talk not found.', 'not_found');
  const access = await projectAccess(c.env.DB, user, t.project_id);
  if (!can(access, 'safety.view') && t.created_by !== user.id) throw new HttpError(404, 'Toolbox talk not found.', 'not_found');
  return c.json({ talk: { ...t, attendees: parseJson(t.attendees, []) }, canDelete: t.created_by === user.id || can(access, 'safety.manage') });
});

safetyRoutes.delete('/toolbox/:id', async (c) => {
  const user = c.get('user');
  const t = await c.env.DB.prepare('SELECT id, project_id, created_by FROM toolbox_talks WHERE id = ? AND deleted_at IS NULL').bind(c.req.param('id')).first<{ id: string; project_id: string; created_by: string }>();
  if (!t) throw new HttpError(404, 'Toolbox talk not found.', 'not_found');
  const access = await projectAccess(c.env.DB, user, t.project_id);
  if (t.created_by !== user.id && !can(access, 'safety.manage')) throw new HttpError(403, 'You cannot delete this record.', 'forbidden');
  await c.env.DB.prepare('UPDATE toolbox_talks SET deleted_at = ? WHERE id = ?').bind(nowIso(), t.id).run();
  return c.json({ ok: true });
});

// ---------------------------------------------------------------- Dashboard

export async function safetySummary(env: Env, user: AuthUser) {
  if (!has(user, 'safety.view')) return null;
  const s = scope(user);
  const today = localDate(await getSetting(env.DB, 'company.timezone'));
  const [open, overdue, lastRecordable, recent] = await env.DB.batch([
    env.DB.prepare(`SELECT COUNT(*) AS n FROM safety_incidents x JOIN projects p ON p.id = x.project_id WHERE x.deleted_at IS NULL AND x.status != 'closed' AND ${s.sql}`).bind(...s.binds),
    env.DB.prepare(`SELECT COUNT(*) AS n FROM safety_actions a JOIN projects p ON p.id = a.project_id WHERE a.deleted_at IS NULL AND a.status = 'open' AND a.due_date < ? AND ${s.sql}`).bind(today, ...s.binds),
    env.DB.prepare(`SELECT MAX(occurred_at) AS at FROM safety_incidents x JOIN projects p ON p.id = x.project_id WHERE x.deleted_at IS NULL AND x.recordable = 1 AND ${s.sql}`).bind(...s.binds),
    env.DB.prepare(
      `SELECT x.id, x.number, x.kind, x.severity, x.status, x.occurred_at, x.description, p.name AS project_name FROM safety_incidents x JOIN projects p ON p.id = x.project_id
        WHERE x.deleted_at IS NULL AND (x.status != 'closed' OR x.occurred_at >= datetime('now', '-14 days')) AND ${s.sql} ORDER BY x.occurred_at DESC LIMIT 6`,
    ).bind(...s.binds),
  ]);
  const at = (lastRecordable.results[0] as { at: string | null }).at;
  return {
    openIncidents: (open.results[0] as { n: number }).n,
    overdueActions: (overdue.results[0] as { n: number }).n,
    daysSinceRecordable: at ? Math.floor((Date.now() - Date.parse(at)) / 86400_000) : null,
    recent: (recent.results as { description: string }[]).map((r) => ({ ...r, description: r.description.slice(0, 160) })),
  };
}
