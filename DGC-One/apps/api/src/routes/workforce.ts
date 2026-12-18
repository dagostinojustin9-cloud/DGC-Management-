import { TIME_OFF_TYPES } from '@dgc/shared';
import { Hono } from 'hono';
import type { AppEnv, AuthUser, Env } from '../env';
import { auditStmt, notifyStmt } from '../lib/audit';
import { has, projectAccess, requirePerm, usersWithPermission, visibleProjectsClause } from '../lib/authz';
import { getSetting } from '../lib/settings';
import { HttpError, addDays, clientIp, localDate, newId, nowIso, weekStart, zonedToUtc } from '../lib/util';
import { body, dateStr, optText, z } from '../lib/validate';

/**
 * Crew scheduling, time off and timesheets.
 *
 *  - schedule.view        see the crew schedule
 *  - schedule.manage      assign people to projects and shifts; approve time off
 *  - timesheets.self      clock in/out, enter and submit own time
 *  - timesheets.approve   approve or reject submitted time, export for payroll
 *
 * Everyone sees their own schedule and their own time off. Nobody approves
 * their own time off or timesheets.
 */
export const workforceRoutes = new Hono<AppEnv>();

const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Expected HH:MM');
const tzOf = (env: Env) => getSetting(env.DB, 'company.timezone');
const noSubs = (u: AuthUser) => {
  if (u.isSubcontractor) throw new HttpError(403, 'Not available to subcontractor accounts.', 'forbidden');
};
const toMin = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
/** Shifts as minute ranges; an end before the start runs past midnight. */
const shiftRange = (s: string, e: string): [number, number] => [toMin(s), toMin(e) <= toMin(s) ? toMin(e) + 1440 : toMin(e)];

async function activeEmployee(env: Env, id: string) {
  const u = await env.DB.prepare("SELECT u.id, u.name FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = ? AND u.status = 'active' AND r.key != 'subcontractor'")
    .bind(id)
    .first<{ id: string; name: string }>();
  if (!u) throw new HttpError(400, 'Unknown employee.', 'validation');
  return u;
}

// =============================================================== Crew schedule

workforceRoutes.get('/schedule', async (c) => {
  const user = c.get('user');
  noSubs(user);
  const tz = await tzOf(c.env);
  const from = dateStr.safeParse(c.req.query('from')).data ?? weekStart(localDate(tz));
  const to = dateStr.safeParse(c.req.query('to')).data ?? addDays(from, 6);
  if (to < from || addDays(from, 62) < to) throw new HttpError(400, 'Choose a range of up to 62 days.', 'validation');
  const mine = c.req.query('mine') === '1' || !has(user, 'schedule.view');
  const projectId = c.req.query('projectId') ?? '';
  const where = ['a.work_date BETWEEN ? AND ?'];
  const binds: unknown[] = [from, to];
  if (mine) {
    where.push('a.user_id = ?');
    binds.push(user.id);
  }
  if (projectId) {
    where.push('a.project_id = ?');
    binds.push(projectId);
  }
  const db = c.env.DB;
  const [rows, off, people] = await db.batch([
    db.prepare(
      `SELECT a.*, u.name AS user_name, u.title AS user_title, p.name AS project_name, p.number AS project_number
         FROM crew_assignments a JOIN users u ON u.id = a.user_id JOIN projects p ON p.id = a.project_id
        WHERE ${where.join(' AND ')} ORDER BY a.work_date, a.start_time, u.name LIMIT 5000`,
    ).bind(...binds),
    db.prepare(
      `SELECT t.id, t.user_id, t.type, t.start_date, t.end_date, u.name AS user_name FROM time_off_requests t JOIN users u ON u.id = t.user_id
        WHERE t.status = 'approved' AND t.end_date >= ? AND t.start_date <= ? ${mine ? 'AND t.user_id = ?' : ''}`,
    ).bind(from, to, ...(mine ? [user.id] : [])),
    mine
      ? db.prepare('SELECT id, name, title, department FROM users WHERE id = ?').bind(user.id)
      : db.prepare(
          `SELECT u.id, u.name, u.title, u.department FROM users u JOIN roles r ON r.id = u.role_id
            WHERE u.status = 'active' AND r.key != 'subcontractor' AND r.key NOT IN ('it_admin') ORDER BY u.department, u.name`,
        ),
  ]);
  return c.json({ from, to, today: localDate(tz), mine, items: rows.results, timeOff: off.results, people: people.results, canManage: has(user, 'schedule.manage') });
});

workforceRoutes.post('/schedule', async (c) => {
  const user = c.get('user');
  noSubs(user);
  requirePerm(user, 'schedule.manage');
  const input = await body(
    c,
    z.object({
      userIds: z.array(z.string().max(64)).min(1).max(100),
      projectId: z.string().max(64),
      dates: z.array(dateStr).min(1).max(62),
      startTime: hhmm,
      endTime: hhmm,
      role: optText(80),
      notes: optText(1000),
    }),
  );
  if (input.startTime === input.endTime) throw new HttpError(400, 'The shift has no length.', 'validation');
  await projectAccess(c.env.DB, user, input.projectId);
  const dates = [...new Set(input.dates)].sort();
  const userIds = [...new Set(input.userIds)];
  for (const id of userIds) await activeEmployee(c.env, id);
  const db = c.env.DB;
  const ph = (n: number) => Array(n).fill('?').join(',');
  const [existing, off, proj] = await db.batch([
    db.prepare(`SELECT user_id, work_date, start_time, end_time FROM crew_assignments WHERE user_id IN (${ph(userIds.length)}) AND work_date BETWEEN ? AND ?`).bind(...userIds, dates[0], dates[dates.length - 1]),
    db.prepare(`SELECT user_id, start_date, end_date FROM time_off_requests WHERE status = 'approved' AND user_id IN (${ph(userIds.length)}) AND end_date >= ? AND start_date <= ?`).bind(...userIds, dates[0], dates[dates.length - 1]),
    db.prepare('SELECT name FROM projects WHERE id = ?').bind(input.projectId),
  ]);
  const ex = existing.results as { user_id: string; work_date: string; start_time: string; end_time: string }[];
  const to = off.results as { user_id: string; start_date: string; end_date: string }[];
  const [ns, ne] = shiftRange(input.startTime, input.endTime);
  const skipped: { userId: string; date: string; reason: string }[] = [];
  const stmts: D1PreparedStatement[] = [];
  const now = nowIso();
  const createdFor = new Map<string, number>();
  for (const uid of userIds) {
    for (const d of dates) {
      if (to.some((t) => t.user_id === uid && t.start_date <= d && t.end_date >= d)) {
        skipped.push({ userId: uid, date: d, reason: 'Approved time off' });
        continue;
      }
      const clash = ex.find((a) => {
        if (a.user_id !== uid || a.work_date !== d) return false;
        const [s, e] = shiftRange(a.start_time, a.end_time);
        return s < ne && ns < e;
      });
      if (clash) {
        skipped.push({ userId: uid, date: d, reason: `Already scheduled ${clash.start_time}–${clash.end_time}` });
        continue;
      }
      stmts.push(
        db.prepare('INSERT INTO crew_assignments (id, user_id, project_id, work_date, start_time, end_time, role, notes, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').bind(
          newId('crw'), uid, input.projectId, d, input.startTime, input.endTime, input.role ?? null, input.notes ?? null, user.id, now, now,
        ),
      );
      createdFor.set(uid, (createdFor.get(uid) ?? 0) + 1);
    }
  }
  const projectName = (proj.results[0] as { name: string } | undefined)?.name ?? 'a project';
  for (const [uid, n] of createdFor) {
    if (uid !== user.id) {
      stmts.push(notifyStmt(db, uid, { type: 'schedule.assigned', title: `Scheduled on ${projectName}`, body: `${n} day${n === 1 ? '' : 's'} from ${dates[0]}, ${input.startTime}–${input.endTime}`, link: '/schedule?mine=1' }));
    }
  }
  if (stmts.length) {
    stmts.push(auditStmt(db, { actorId: user.id, action: 'schedule.assign', entityType: 'project', entityId: input.projectId, projectId: input.projectId, summary: `${user.name} scheduled ${createdFor.size} people on ${projectName}`, ip: clientIp(c.req.raw) }));
    for (let i = 0; i < stmts.length; i += 100) await db.batch(stmts.slice(i, i + 100));
  }
  return c.json({ created: [...createdFor.values()].reduce((a, b) => a + b, 0), skipped }, 201);
});

workforceRoutes.patch('/schedule/:id', async (c) => {
  const user = c.get('user');
  noSubs(user);
  requirePerm(user, 'schedule.manage');
  const a = await c.env.DB.prepare('SELECT * FROM crew_assignments WHERE id = ?').bind(c.req.param('id')).first<{ id: string; user_id: string; work_date: string; start_time: string; end_time: string; project_id: string }>();
  if (!a) throw new HttpError(404, 'Assignment not found.', 'not_found');
  const input = await body(c, z.object({ projectId: z.string().max(64).optional(), workDate: dateStr.optional(), startTime: hhmm.optional(), endTime: hhmm.optional(), role: optText(80), notes: optText(1000) }));
  if (input.projectId) await projectAccess(c.env.DB, user, input.projectId);
  const d = input.workDate ?? a.work_date;
  const st = input.startTime ?? a.start_time;
  const et = input.endTime ?? a.end_time;
  if (st === et) throw new HttpError(400, 'The shift has no length.', 'validation');
  const [ns, ne] = shiftRange(st, et);
  const others = await c.env.DB.prepare('SELECT start_time, end_time FROM crew_assignments WHERE user_id = ? AND work_date = ? AND id != ?').bind(a.user_id, d, a.id).all<{ start_time: string; end_time: string }>();
  if (others.results.some((o) => { const [s, e] = shiftRange(o.start_time, o.end_time); return s < ne && ns < e; })) throw new HttpError(409, 'That overlaps another shift for this person.', 'conflict');
  await c.env.DB.prepare('UPDATE crew_assignments SET project_id = ?, work_date = ?, start_time = ?, end_time = ?, role = COALESCE(?, role), notes = COALESCE(?, notes), updated_at = ? WHERE id = ?')
    .bind(input.projectId ?? a.project_id, d, st, et, input.role ?? null, input.notes ?? null, nowIso(), a.id)
    .run();
  return c.json({ ok: true });
});

workforceRoutes.delete('/schedule/:id', async (c) => {
  const user = c.get('user');
  noSubs(user);
  requirePerm(user, 'schedule.manage');
  const r = await c.env.DB.prepare('DELETE FROM crew_assignments WHERE id = ?').bind(c.req.param('id')).run();
  if (!r.meta.changes) throw new HttpError(404, 'Assignment not found.', 'not_found');
  return c.json({ ok: true });
});

/** Copy one week's assignments to another week (skipping time off and overlaps). */
workforceRoutes.post('/schedule/copy-week', async (c) => {
  const user = c.get('user');
  noSubs(user);
  requirePerm(user, 'schedule.manage');
  const input = await body(c, z.object({ fromWeek: dateStr, toWeek: dateStr, projectId: z.string().max(64).optional() }));
  const from = weekStart(input.fromWeek);
  const to = weekStart(input.toWeek);
  if (from === to) throw new HttpError(400, 'Choose a different week.', 'validation');
  const shift = Math.round((Date.parse(to) - Date.parse(from)) / 86400_000);
  const db = c.env.DB;
  const src = await db
    .prepare(`SELECT * FROM crew_assignments WHERE work_date BETWEEN ? AND ? ${input.projectId ? 'AND project_id = ?' : ''}`)
    .bind(from, addDays(from, 6), ...(input.projectId ? [input.projectId] : []))
    .all<{ user_id: string; project_id: string; work_date: string; start_time: string; end_time: string; role: string | null; notes: string | null }>();
  const [existing, off] = await db.batch([
    db.prepare('SELECT user_id, work_date, start_time, end_time FROM crew_assignments WHERE work_date BETWEEN ? AND ?').bind(to, addDays(to, 6)),
    db.prepare("SELECT user_id, start_date, end_date FROM time_off_requests WHERE status = 'approved' AND end_date >= ? AND start_date <= ?").bind(to, addDays(to, 6)),
  ]);
  const ex = existing.results as { user_id: string; work_date: string; start_time: string; end_time: string }[];
  const offs = off.results as { user_id: string; start_date: string; end_date: string }[];
  const stmts: D1PreparedStatement[] = [];
  let skipped = 0;
  const now = nowIso();
  const projects = new Set<string>();
  for (const a of src.results) {
    const d = addDays(a.work_date, shift);
    const [ns, ne] = shiftRange(a.start_time, a.end_time);
    if (offs.some((t) => t.user_id === a.user_id && t.start_date <= d && t.end_date >= d) || ex.some((b) => b.user_id === a.user_id && b.work_date === d && (() => { const [s, e] = shiftRange(b.start_time, b.end_time); return s < ne && ns < e; })())) {
      skipped++;
      continue;
    }
    projects.add(a.project_id);
    ex.push({ user_id: a.user_id, work_date: d, start_time: a.start_time, end_time: a.end_time });
    stmts.push(
      db.prepare('INSERT INTO crew_assignments (id, user_id, project_id, work_date, start_time, end_time, role, notes, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').bind(
        newId('crw'), a.user_id, a.project_id, d, a.start_time, a.end_time, a.role, a.notes, user.id, now, now,
      ),
    );
  }
  for (const p of projects) await projectAccess(db, user, p);
  for (let i = 0; i < stmts.length; i += 100) await db.batch(stmts.slice(i, i + 100));
  return c.json({ created: stmts.length, skipped });
});

/** Who is scheduled today and who is on the clock (dashboard). */
export async function crewToday(env: Env, user: AuthUser) {
  if (!has(user, 'schedule.view') || user.isSubcontractor) return null;
  const today = localDate(await tzOf(env));
  const vis = visibleProjectsClause(user);
  const [byProject, onClock, offToday] = await env.DB.batch([
    env.DB.prepare(
      `SELECT p.id AS project_id, p.name AS project_name, COUNT(DISTINCT a.user_id) AS scheduled,
              COUNT(DISTINCT CASE WHEN t.id IS NOT NULL THEN a.user_id END) AS on_clock
         FROM crew_assignments a JOIN projects p ON p.id = a.project_id
         LEFT JOIN time_entries t ON t.user_id = a.user_id AND t.clock_out IS NULL AND t.deleted_at IS NULL
        WHERE a.work_date = ? AND ${vis.sql} GROUP BY p.id ORDER BY scheduled DESC LIMIT 10`,
    ).bind(today, ...vis.binds),
    env.DB.prepare('SELECT COUNT(*) AS n FROM time_entries WHERE clock_out IS NULL AND deleted_at IS NULL'),
    env.DB.prepare("SELECT COUNT(DISTINCT user_id) AS n FROM time_off_requests WHERE status = 'approved' AND start_date <= ? AND end_date >= ?").bind(today, today),
  ]);
  return {
    date: today,
    projects: byProject.results,
    scheduled: (byProject.results as { scheduled: number }[]).reduce((a, b) => a + b.scheduled, 0),
    onClock: (onClock.results[0] as { n: number }).n,
    offToday: (offToday.results[0] as { n: number }).n,
  };
}

// =============================================================== Time off

const TYPES = Object.keys(TIME_OFF_TYPES) as [string, ...string[]];

workforceRoutes.get('/time-off', async (c) => {
  const user = c.get('user');
  noSubs(user);
  const team = c.req.query('scope') === 'team';
  if (team) requirePerm(user, 'schedule.manage');
  const status = c.req.query('status') ?? '';
  const where = [team ? '1=1' : 't.user_id = ?'];
  const binds: unknown[] = team ? [] : [user.id];
  if (['pending', 'approved', 'denied', 'cancelled'].includes(status)) {
    where.push('t.status = ?');
    binds.push(status);
  }
  if (team && !status) where.push("(t.status = 'pending' OR t.end_date >= date('now', '-30 days'))");
  const rows = await c.env.DB.prepare(
    `SELECT t.*, u.name AS user_name, u.title AS user_title, d.name AS decided_by_name FROM time_off_requests t
       JOIN users u ON u.id = t.user_id LEFT JOIN users d ON d.id = t.decided_by
      WHERE ${where.join(' AND ')} ORDER BY t.status = 'pending' DESC, t.start_date DESC LIMIT 300`,
  )
    .bind(...binds)
    .all();
  return c.json({ items: rows.results, canApprove: has(user, 'schedule.manage') });
});

workforceRoutes.post('/time-off', async (c) => {
  const user = c.get('user');
  noSubs(user);
  const input = await body(c, z.object({ type: z.enum(TYPES), startDate: dateStr, endDate: dateStr, hours: z.number().positive().max(2000).nullable().optional(), reason: optText(1000) }));
  if (input.endDate < input.startDate) throw new HttpError(400, 'The end date is before the start date.', 'validation');
  if (addDays(input.startDate, 120) < input.endDate) throw new HttpError(400, 'Requests can cover at most 120 days.', 'validation');
  const overlap = await c.env.DB.prepare("SELECT 1 FROM time_off_requests WHERE user_id = ? AND status IN ('pending','approved') AND end_date >= ? AND start_date <= ?")
    .bind(user.id, input.startDate, input.endDate)
    .first();
  if (overlap) throw new HttpError(409, 'You already have a request covering some of those days.', 'conflict');
  const id = newId('tof');
  const stmts = [
    c.env.DB.prepare('INSERT INTO time_off_requests (id, user_id, type, start_date, end_date, hours, reason, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').bind(
      id, user.id, input.type, input.startDate, input.endDate, input.hours ?? null, input.reason ?? null, nowIso(),
    ),
  ];
  for (const m of await usersWithPermission(c.env.DB, 'schedule.manage', user.id)) {
    stmts.push(notifyStmt(c.env.DB, m, { type: 'time_off.requested', title: `Time off request: ${user.name}`, body: `${TIME_OFF_TYPES[input.type as keyof typeof TIME_OFF_TYPES]}, ${input.startDate} to ${input.endDate}`, link: '/schedule/time-off' }));
  }
  await c.env.DB.batch(stmts);
  return c.json({ id }, 201);
});

workforceRoutes.patch('/time-off/:id', async (c) => {
  const user = c.get('user');
  noSubs(user);
  const t = await c.env.DB.prepare('SELECT * FROM time_off_requests WHERE id = ?').bind(c.req.param('id')).first<{ id: string; user_id: string; status: string; start_date: string; end_date: string; type: string }>();
  if (!t) throw new HttpError(404, 'Request not found.', 'not_found');
  const own = t.user_id === user.id;
  const manager = has(user, 'schedule.manage');
  if (!own && !manager) throw new HttpError(404, 'Request not found.', 'not_found');
  const input = await body(c, z.object({ status: z.enum(['approved', 'denied', 'cancelled']), note: optText(1000) }));
  if (input.status === 'cancelled') {
    if (!['pending', 'approved'].includes(t.status)) throw new HttpError(409, 'This request is already closed.', 'conflict');
    if (!own && !manager) throw new HttpError(403, 'You cannot cancel this request.', 'forbidden');
  } else {
    if (!manager) throw new HttpError(403, 'You do not have permission to approve time off.', 'forbidden');
    if (own) throw new HttpError(403, 'You cannot approve your own request.', 'forbidden');
    if (t.status !== 'pending') throw new HttpError(409, 'This request was already decided.', 'conflict');
  }
  const stmts = [
    c.env.DB.prepare('UPDATE time_off_requests SET status = ?, decided_by = ?, decided_at = ?, decision_note = ? WHERE id = ?').bind(input.status, user.id, nowIso(), input.note ?? null, t.id),
    auditStmt(c.env.DB, { actorId: user.id, action: `time_off.${input.status}`, entityType: 'user', entityId: t.user_id, summary: `${user.name} ${input.status} time off ${t.start_date} to ${t.end_date}`, ip: clientIp(c.req.raw) }),
  ];
  if (!own) stmts.push(notifyStmt(c.env.DB, t.user_id, { type: 'time_off.decided', title: `Time off ${input.status}`, body: `${t.start_date} to ${t.end_date}${input.note ? ` — ${input.note}` : ''}`, link: '/schedule/time-off' }));
  await c.env.DB.batch(stmts);
  // Shifts already scheduled on approved days are reported so the scheduler can reassign them.
  let conflicts: unknown[] = [];
  if (input.status === 'approved') {
    conflicts = (
      await c.env.DB.prepare('SELECT a.id, a.work_date, p.name AS project_name FROM crew_assignments a JOIN projects p ON p.id = a.project_id WHERE a.user_id = ? AND a.work_date BETWEEN ? AND ? ORDER BY a.work_date')
        .bind(t.user_id, t.start_date, t.end_date)
        .all()
    ).results;
  }
  return c.json({ ok: true, conflicts });
});

// =============================================================== Timesheets

interface EntryRow {
  id: string;
  user_id: string;
  project_id: string | null;
  work_date: string;
  clock_in: string;
  clock_out: string | null;
  break_minutes: number;
  status: string;
}

const hoursBetween = (a: string, b: string, breakMin: number) => Math.round(((Date.parse(b) - Date.parse(a)) / 3600_000 - breakMin / 60) * 100) / 100;

async function overlapsOwn(env: Env, userId: string, start: string, end: string, exceptId = '') {
  return env.DB.prepare(
    `SELECT 1 FROM time_entries WHERE user_id = ? AND deleted_at IS NULL AND id != ?
       AND clock_in < ? AND COALESCE(clock_out, '9999') > ? LIMIT 1`,
  )
    .bind(userId, exceptId, end, start)
    .first();
}

async function checkProject(env: Env, user: AuthUser, projectId: string | null | undefined) {
  if (projectId) await projectAccess(env.DB, user, projectId);
}

workforceRoutes.get('/timesheets/me', async (c) => {
  const user = c.get('user');
  requirePerm(user, 'timesheets.self');
  noSubs(user);
  const tz = await tzOf(c.env);
  const week = weekStart(dateStr.safeParse(c.req.query('week')).data ?? localDate(tz));
  const db = c.env.DB;
  const [entries, open, sched] = await db.batch([
    db.prepare(
      `SELECT t.*, p.name AS project_name, a.name AS approved_by_name FROM time_entries t LEFT JOIN projects p ON p.id = t.project_id LEFT JOIN users a ON a.id = t.approved_by
        WHERE t.user_id = ? AND t.deleted_at IS NULL AND t.work_date BETWEEN ? AND ? ORDER BY t.clock_in`,
    ).bind(user.id, week, addDays(week, 6)),
    db.prepare('SELECT t.*, p.name AS project_name FROM time_entries t LEFT JOIN projects p ON p.id = t.project_id WHERE t.user_id = ? AND t.clock_out IS NULL AND t.deleted_at IS NULL').bind(user.id),
    db.prepare('SELECT a.project_id, p.name AS project_name, a.start_time, a.end_time FROM crew_assignments a JOIN projects p ON p.id = a.project_id WHERE a.user_id = ? AND a.work_date = ? ORDER BY a.start_time').bind(user.id, localDate(tz)),
  ]);
  return c.json({ week, today: localDate(tz), timeZone: tz, entries: entries.results, open: open.results[0] ?? null, scheduledToday: sched.results });
});

workforceRoutes.post('/timesheets/clock-in', async (c) => {
  const user = c.get('user');
  requirePerm(user, 'timesheets.self');
  noSubs(user);
  const input = await body(c, z.object({ projectId: z.string().max(64).nullable().optional(), costCode: optText(40), notes: optText(1000) }));
  await checkProject(c.env, user, input.projectId);
  const now = nowIso();
  const id = newId('tim');
  try {
    await c.env.DB.prepare(
      `INSERT INTO time_entries (id, user_id, project_id, work_date, clock_in, cost_code, notes, source, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'clock', ?, ?)`,
    )
      .bind(id, user.id, input.projectId ?? null, localDate(await tzOf(c.env)), now, input.costCode ?? null, input.notes ?? null, now, now)
      .run();
  } catch (e) {
    if (String(e).includes('UNIQUE')) throw new HttpError(409, 'You are already clocked in.', 'conflict');
    throw e;
  }
  return c.json({ id, clockIn: now }, 201);
});

workforceRoutes.post('/timesheets/clock-out', async (c) => {
  const user = c.get('user');
  requirePerm(user, 'timesheets.self');
  noSubs(user);
  const input = await body(c, z.object({ breakMinutes: z.number().int().min(0).max(600).default(0), notes: optText(1000) }));
  const open = await c.env.DB.prepare('SELECT * FROM time_entries WHERE user_id = ? AND clock_out IS NULL AND deleted_at IS NULL').bind(user.id).first<EntryRow & { notes: string | null }>();
  if (!open) throw new HttpError(409, 'You are not clocked in.', 'conflict');
  const now = nowIso();
  const hours = hoursBetween(open.clock_in, now, input.breakMinutes);
  if (hours < 0) throw new HttpError(400, 'The break is longer than the time worked.', 'validation');
  await c.env.DB.prepare('UPDATE time_entries SET clock_out = ?, break_minutes = ?, hours = ?, notes = COALESCE(?, notes), updated_at = ? WHERE id = ?')
    .bind(now, input.breakMinutes, hours, input.notes ?? null, now, open.id)
    .run();
  return c.json({ id: open.id, hours });
});

const manualSchema = z.object({
  workDate: dateStr,
  startTime: hhmm,
  endTime: hhmm,
  breakMinutes: z.number().int().min(0).max(600).default(0),
  projectId: z.string().max(64).nullable().optional(),
  costCode: optText(40),
  notes: optText(1000),
});

async function manualTimes(env: Env, input: z.infer<typeof manualSchema>) {
  const tz = await tzOf(env);
  if (input.workDate > localDate(tz)) throw new HttpError(400, 'You cannot enter time for a future date.', 'validation');
  if (input.workDate < addDays(localDate(tz), -60)) throw new HttpError(400, 'Time older than 60 days must be entered by payroll.', 'validation');
  const start = zonedToUtc(input.workDate, input.startTime, tz);
  let end = zonedToUtc(input.workDate, input.endTime, tz);
  if (end <= start) end = zonedToUtc(addDays(input.workDate, 1), input.endTime, tz); // overnight shift
  const s = start.toISOString();
  const e = end.toISOString();
  const hours = hoursBetween(s, e, input.breakMinutes);
  if (hours <= 0) throw new HttpError(400, 'The break is longer than the time worked.', 'validation');
  return { s, e, hours };
}

workforceRoutes.post('/timesheets/entries', async (c) => {
  const user = c.get('user');
  requirePerm(user, 'timesheets.self');
  noSubs(user);
  const input = await body(c, manualSchema);
  await checkProject(c.env, user, input.projectId);
  const { s, e, hours } = await manualTimes(c.env, input);
  if (await overlapsOwn(c.env, user.id, s, e)) throw new HttpError(409, 'That overlaps time you already entered.', 'conflict');
  const id = newId('tim');
  const now = nowIso();
  await c.env.DB.prepare(
    `INSERT INTO time_entries (id, user_id, project_id, work_date, clock_in, clock_out, break_minutes, hours, cost_code, notes, source, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'manual', ?, ?)`,
  )
    .bind(id, user.id, input.projectId ?? null, input.workDate, s, e, input.breakMinutes, hours, input.costCode ?? null, input.notes ?? null, now, now)
    .run();
  return c.json({ id, hours }, 201);
});

async function ownEditable(env: Env, user: AuthUser, id: string) {
  const t = await env.DB.prepare('SELECT * FROM time_entries WHERE id = ? AND deleted_at IS NULL').bind(id).first<EntryRow>();
  if (!t || t.user_id !== user.id) throw new HttpError(404, 'Time entry not found.', 'not_found');
  if (!['draft', 'rejected'].includes(t.status)) throw new HttpError(409, 'Submitted and approved time cannot be changed. Ask your approver to reject it first.', 'locked');
  return t;
}

workforceRoutes.patch('/timesheets/entries/:id', async (c) => {
  const user = c.get('user');
  requirePerm(user, 'timesheets.self');
  const t = await ownEditable(c.env, user, c.req.param('id'));
  if (!t.clock_out) throw new HttpError(409, 'Clock out before editing this entry.', 'conflict');
  const input = await body(c, manualSchema);
  await checkProject(c.env, user, input.projectId);
  const { s, e, hours } = await manualTimes(c.env, input);
  if (await overlapsOwn(c.env, user.id, s, e, t.id)) throw new HttpError(409, 'That overlaps time you already entered.', 'conflict');
  await c.env.DB.prepare(
    `UPDATE time_entries SET project_id = ?, work_date = ?, clock_in = ?, clock_out = ?, break_minutes = ?, hours = ?, cost_code = ?, notes = ?,
            source = 'manual', status = 'draft', reject_reason = NULL, updated_at = ? WHERE id = ?`,
  )
    .bind(input.projectId ?? null, input.workDate, s, e, input.breakMinutes, hours, input.costCode ?? null, input.notes ?? null, nowIso(), t.id)
    .run();
  return c.json({ ok: true, hours });
});

workforceRoutes.delete('/timesheets/entries/:id', async (c) => {
  const user = c.get('user');
  requirePerm(user, 'timesheets.self');
  const t = await ownEditable(c.env, user, c.req.param('id'));
  await c.env.DB.prepare('UPDATE time_entries SET deleted_at = ? WHERE id = ?').bind(nowIso(), t.id).run();
  return c.json({ ok: true });
});

workforceRoutes.post('/timesheets/submit', async (c) => {
  const user = c.get('user');
  requirePerm(user, 'timesheets.self');
  noSubs(user);
  const input = await body(c, z.object({ week: dateStr }));
  const week = weekStart(input.week);
  const end = addDays(week, 6);
  const open = await c.env.DB.prepare('SELECT 1 FROM time_entries WHERE user_id = ? AND clock_out IS NULL AND deleted_at IS NULL AND work_date BETWEEN ? AND ?').bind(user.id, week, end).first();
  if (open) throw new HttpError(409, 'Clock out before submitting this week.', 'conflict');
  const r = await c.env.DB.prepare(
    `UPDATE time_entries SET status = 'submitted', submitted_at = ?, reject_reason = NULL, updated_at = ?
      WHERE user_id = ? AND deleted_at IS NULL AND status IN ('draft','rejected') AND work_date BETWEEN ? AND ?`,
  )
    .bind(nowIso(), nowIso(), user.id, week, end)
    .run();
  if (!r.meta.changes) throw new HttpError(409, 'There is no unsubmitted time in this week.', 'conflict');
  return c.json({ submitted: r.meta.changes });
});

workforceRoutes.get('/timesheets/approvals', async (c) => {
  const user = c.get('user');
  requirePerm(user, 'timesheets.approve');
  noSubs(user);
  const tz = await tzOf(c.env);
  const week = weekStart(dateStr.safeParse(c.req.query('week')).data ?? addDays(localDate(tz), -7));
  const status = c.req.query('status') ?? 'submitted';
  const where = ['t.deleted_at IS NULL', 't.work_date BETWEEN ? AND ?', 't.clock_out IS NOT NULL'];
  const binds: unknown[] = [week, addDays(week, 6)];
  if (['draft', 'submitted', 'approved', 'rejected'].includes(status)) {
    where.push('t.status = ?');
    binds.push(status);
  }
  const rows = await c.env.DB.prepare(
    `SELECT t.id, t.user_id, u.name AS user_name, u.employee_number, t.project_id, p.name AS project_name, t.work_date, t.clock_in, t.clock_out,
            t.break_minutes, t.hours, t.cost_code, t.notes, t.source, t.status, t.reject_reason, t.submitted_at, a.name AS approved_by_name
       FROM time_entries t JOIN users u ON u.id = t.user_id LEFT JOIN projects p ON p.id = t.project_id LEFT JOIN users a ON a.id = t.approved_by
      WHERE ${where.join(' AND ')} ORDER BY u.name, t.clock_in LIMIT 5000`,
  )
    .bind(...binds)
    .all();
  return c.json({ week, items: rows.results, selfId: user.id });
});

workforceRoutes.post('/timesheets/decide', async (c) => {
  const user = c.get('user');
  requirePerm(user, 'timesheets.approve');
  noSubs(user);
  const input = await body(c, z.object({ entryIds: z.array(z.string().max(64)).min(1).max(500), action: z.enum(['approve', 'reject']), reason: optText(1000) }));
  if (input.action === 'reject' && !input.reason) throw new HttpError(400, 'Give a reason so the employee can fix it.', 'validation');
  const ids = [...new Set(input.entryIds)];
  const rows = await c.env.DB.prepare(`SELECT id, user_id, status, work_date FROM time_entries WHERE deleted_at IS NULL AND id IN (${ids.map(() => '?').join(',')})`)
    .bind(...ids)
    .all<{ id: string; user_id: string; status: string; work_date: string }>();
  if (rows.results.length !== ids.length) throw new HttpError(404, 'Some entries were not found.', 'not_found');
  if (rows.results.some((r) => r.user_id === user.id)) throw new HttpError(403, 'You cannot approve your own time.', 'forbidden');
  const allowed = input.action === 'approve' ? ['submitted'] : ['submitted', 'approved'];
  if (rows.results.some((r) => !allowed.includes(r.status))) throw new HttpError(409, `Only ${allowed.join(' or ')} time can be ${input.action === 'approve' ? 'approved' : 'rejected'}.`, 'conflict');
  const now = nowIso();
  const db = c.env.DB;
  const stmts: D1PreparedStatement[] = ids.map((id) =>
    input.action === 'approve'
      ? db.prepare("UPDATE time_entries SET status = 'approved', approved_by = ?, approved_at = ?, updated_at = ? WHERE id = ?").bind(user.id, now, now, id)
      : db.prepare("UPDATE time_entries SET status = 'rejected', reject_reason = ?, approved_by = NULL, approved_at = NULL, updated_at = ? WHERE id = ?").bind(input.reason, now, id),
  );
  const byUser = new Map<string, number>();
  for (const r of rows.results) byUser.set(r.user_id, (byUser.get(r.user_id) ?? 0) + 1);
  for (const [uid, n] of byUser) {
    stmts.push(
      notifyStmt(db, uid, {
        type: `timesheet.${input.action}`,
        title: input.action === 'approve' ? `${n} time entr${n === 1 ? 'y' : 'ies'} approved` : `${n} time entr${n === 1 ? 'y' : 'ies'} returned for changes`,
        body: input.reason ?? undefined,
        link: `/timesheets?week=${weekStart(rows.results.find((r) => r.user_id === uid)!.work_date)}`,
      }),
    );
  }
  stmts.push(auditStmt(db, { actorId: user.id, action: `timesheet.${input.action}`, entityType: 'time_entry', summary: `${user.name} ${input.action === 'approve' ? 'approved' : 'rejected'} ${ids.length} time entries`, details: { ids }, ip: clientIp(c.req.raw) }));
  for (let i = 0; i < stmts.length; i += 100) await db.batch(stmts.slice(i, i + 100));
  return c.json({ ok: true, count: ids.length });
});

/** Neutralise spreadsheet formulas in exported text (CSV injection). */
function csvCell(v: unknown): string {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

workforceRoutes.get('/timesheets/export', async (c) => {
  const user = c.get('user');
  requirePerm(user, 'timesheets.approve');
  noSubs(user);
  const tz = await tzOf(c.env);
  const week = weekStart(dateStr.safeParse(c.req.query('week')).data ?? addDays(localDate(tz), -7));
  const status = c.req.query('status') === 'all' ? null : 'approved';
  const rows = await c.env.DB.prepare(
    `SELECT u.name, u.employee_number, t.work_date, p.number AS project_number, p.name AS project_name, t.cost_code, t.clock_in, t.clock_out, t.break_minutes, t.hours, t.status, a.name AS approver
       FROM time_entries t JOIN users u ON u.id = t.user_id LEFT JOIN projects p ON p.id = t.project_id LEFT JOIN users a ON a.id = t.approved_by
      WHERE t.deleted_at IS NULL AND t.clock_out IS NOT NULL AND t.work_date BETWEEN ? AND ? ${status ? 'AND t.status = ?' : ''}
      ORDER BY u.name, t.clock_in`,
  )
    .bind(week, addDays(week, 6), ...(status ? [status] : []))
    .all<Record<string, unknown>>();
  const time = (iso: unknown) => (iso ? new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(iso as string)) : '');
  const header = ['Employee', 'Employee #', 'Date', 'Project #', 'Project', 'Cost code', 'In', 'Out', 'Break (min)', 'Hours', 'Status', 'Approved by'];
  const lines = [header.join(',')];
  for (const r of rows.results) {
    lines.push([r.name, r.employee_number, r.work_date, r.project_number, r.project_name, r.cost_code, time(r.clock_in), time(r.clock_out), r.break_minutes, r.hours, r.status, r.approver].map(csvCell).join(','));
  }
  await auditStmt(c.env.DB, { actorId: user.id, action: 'timesheet.export', entityType: 'time_entry', summary: `${user.name} exported timesheets for the week of ${week}`, ip: clientIp(c.req.raw) }).run();
  return new Response(lines.join('\r\n') + '\r\n', {
    headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="timesheets-${week}.csv"`, 'Cache-Control': 'no-store' },
  });
});
