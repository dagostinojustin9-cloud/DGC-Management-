import { DASHBOARD_WIDGETS } from '@dgc/shared';
import { Hono } from 'hono';
import type { AppEnv } from '../env';
import { requirePerm, visibleProjectsClause } from '../lib/authz';
import { isoDate } from '../lib/util';
import { pendingDocumentApprovals } from './documents';
import { pendingRevisionCount } from './drawings';
import { latestDroneDatasets } from './drone';
import { recentDailyReports } from './dailyReports';
import { equipmentSummary } from './equipment';
import { safetySummary } from './safety';
import { crewToday } from './workforce';

export const dashboardRoutes = new Hono<AppEnv>();

/**
 * Expected progress from the planned schedule: the linear fraction of the planned
 * duration that has elapsed. "Behind schedule" = actual progress more than 10
 * points below expected, or past the estimated completion date and not complete.
 */
export function expectedProgress(start: string | null, end: string | null, today = new Date()): number | null {
  if (!start || !end) return null;
  const s = Date.parse(start);
  const e = Date.parse(end);
  if (!(e > s)) return null;
  const t = today.getTime();
  return Math.max(0, Math.min(100, ((t - s) / (e - s)) * 100));
}

dashboardRoutes.get('/', async (c) => {
  const user = c.get('user');
  requirePerm(user, 'dashboard.view');
  const db = c.env.DB;

  // Which sections this user sees: permission + admin-configured visibility for the role.
  const cfg = await db
    .prepare('SELECT widget_key, visible, position FROM dashboard_role_widgets WHERE role_id = ?')
    .bind(user.roleId)
    .all<{ widget_key: string; visible: number; position: number }>();
  const cfgMap = new Map(cfg.results.map((r) => [r.widget_key, r]));
  const sections = DASHBOARD_WIDGETS.filter((w) => w.available && user.permissions.has(w.permission))
    .filter((w) => cfgMap.get(w.key)?.visible !== 0)
    .sort((a, b) => (cfgMap.get(a.key)?.position ?? 999) - (cfgMap.get(b.key)?.position ?? 999))
    .map((w) => w.key);

  const vis = visibleProjectsClause(user);
  const today = isoDate(new Date());
  const in30 = isoDate(new Date(Date.now() + 30 * 86400_000));

  const [projects, deadlines, milestones, activity] = await db.batch([
    db
      .prepare(
        `SELECT p.id, p.name, p.number, p.status, p.progress_percent, p.start_date, p.estimated_completion_date, p.city, p.state, p.is_demo,
                pm.name AS project_manager_name
           FROM projects p LEFT JOIN users pm ON pm.id = p.project_manager_id
          WHERE p.status != 'archived' AND ${vis.sql}
          ORDER BY p.estimated_completion_date`,
      )
      .bind(...vis.binds),
    db
      .prepare(
        `SELECT t.id, t.name, t.end_date AS due_date, t.status, p.id AS project_id, p.name AS project_name, 'task' AS kind
           FROM tasks t JOIN projects p ON p.id = t.project_id
          WHERE t.status != 'done' AND t.end_date IS NOT NULL AND t.end_date <= ? AND p.status IN ('active','planning','on_hold') AND ${vis.sql}
          ORDER BY t.end_date LIMIT 15`,
      )
      .bind(in30, ...vis.binds),
    db
      .prepare(
        `SELECT m.id, m.name, m.due_date, p.id AS project_id, p.name AS project_name, 'milestone' AS kind
           FROM milestones m JOIN projects p ON p.id = m.project_id
          WHERE m.completed_at IS NULL AND m.due_date <= ? AND p.status IN ('active','planning','on_hold') AND ${vis.sql}
          ORDER BY m.due_date LIMIT 15`,
      )
      .bind(in30, ...vis.binds),
    db
      .prepare(
        `SELECT a.id, a.summary, a.action, a.entity_type, a.entity_id, a.project_id, a.created_at, u.name AS actor_name
           FROM audit_log a LEFT JOIN users u ON u.id = a.actor_id
          WHERE a.project_id IS NOT NULL AND a.project_id IN (SELECT p.id FROM projects p WHERE ${vis.sql})
          ORDER BY a.created_at DESC LIMIT 15`,
      )
      .bind(...vis.binds),
  ]);

  type P = {
    id: string;
    name: string;
    status: string;
    progress_percent: number;
    start_date: string | null;
    estimated_completion_date: string | null;
  };
  const projRows = (projects.results as P[]).map((p) => {
    const expected = expectedProgress(p.start_date, p.estimated_completion_date);
    const overdue = !!p.estimated_completion_date && p.estimated_completion_date < today && p.progress_percent < 100;
    const behind = p.status === 'active' && (overdue || (expected !== null && p.progress_percent + 10 < expected));
    return { ...p, expected_progress: expected === null ? null : Math.round(expected), behind_schedule: behind };
  });

  const active = projRows.filter((p) => p.status === 'active');
  const avg = active.length ? active.reduce((s, p) => s + p.progress_percent, 0) / active.length : 0;

  const allDeadlines = [...(deadlines.results as { due_date: string }[]), ...(milestones.results as { due_date: string }[])]
    .sort((a, b) => a.due_date.localeCompare(b.due_date))
    .slice(0, 15)
    .map((d) => ({ ...d, overdue: d.due_date < today }));

  // Pending approvals that this user can act on. Modules add to this list as they are built.
  const approvals: { kind: string; label: string; count: number; link: string }[] = [];
  if (user.permissions.has('documents.view')) {
    const n = await pendingDocumentApprovals(db, user);
    if (n) approvals.push({ kind: 'documents', label: 'Documents awaiting approval', count: n, link: '/documents/view/approval' });
  }
  {
    const n = await pendingRevisionCount(db, user);
    if (n) approvals.push({ kind: 'drawings', label: 'Drawing revisions awaiting approval', count: n, link: '/drawings/pending' });
  }

  if (user.permissions.has('timesheets.approve') && !user.isSubcontractor) {
    const r = await db.prepare("SELECT COUNT(DISTINCT user_id) AS n FROM time_entries WHERE status = 'submitted' AND deleted_at IS NULL AND user_id != ?").bind(user.id).first<{ n: number }>();
    if (r?.n) approvals.push({ kind: 'timesheets', label: `Timesheets awaiting approval (${r.n} ${r.n === 1 ? 'person' : 'people'})`, count: r.n, link: '/timesheets/approvals' });
  }
  if (user.permissions.has('schedule.manage') && !user.isSubcontractor) {
    const r = await db.prepare("SELECT COUNT(*) AS n FROM time_off_requests WHERE status = 'pending' AND user_id != ?").bind(user.id).first<{ n: number }>();
    if (r?.n) approvals.push({ kind: 'time_off', label: 'Time off requests', count: r.n, link: '/schedule/time-off' });
  }
  if (user.permissions.has('equipment.manage') && !user.isSubcontractor) {
    const r = await db.prepare("SELECT COUNT(*) AS n FROM equipment_reservations WHERE status = 'requested'").first<{ n: number }>();
    if (r?.n) approvals.push({ kind: 'equipment', label: 'Equipment reservation requests', count: r.n, link: '/equipment/reservations' });
  }
  {
    // Daily reports on projects where this user may approve (company permission or PM/superintendent role).
    const companyApprover = user.permissions.has('daily_reports.approve') && !user.isSubcontractor;
    const r = await db
      .prepare(
        `SELECT COUNT(*) AS n FROM daily_reports r JOIN projects p ON p.id = r.project_id
          WHERE r.status = 'submitted' AND r.deleted_at IS NULL AND (r.submitted_by IS NULL OR r.submitted_by != ?) AND ${vis.sql}
            AND (${companyApprover ? '1=1' : '0=1'} OR (? = 0 AND r.project_id IN (SELECT project_id FROM project_members WHERE user_id = ? AND project_role IN ('project_manager','superintendent'))))`,
      )
      .bind(user.id, ...vis.binds, user.isSubcontractor ? 1 : 0, user.id)
      .first<{ n: number }>();
    if (r?.n) approvals.push({ kind: 'daily_reports', label: 'Daily reports awaiting approval', count: r.n, link: '/daily-reports?status=submitted' });
  }

  // Drawings: recent current revisions and open drawing issues in visible projects.
  let drawingRevisions: unknown[] = [];
  let drawingIssues: unknown[] = [];
  if (sections.includes('drawing_revisions')) {
    const r = await db
      .prepare(
        `SELECT r.id, r.revision, r.decided_at, s.id AS sheet_id, s.number, s.title, p.id AS project_id, p.name AS project_name
           FROM drawing_revisions r JOIN drawing_sheets s ON s.id = r.sheet_id AND s.deleted_at IS NULL JOIN projects p ON p.id = r.project_id
          WHERE r.status = 'current' AND p.status != 'archived' AND ${vis.sql}
          ORDER BY r.decided_at DESC LIMIT 8`,
      )
      .bind(...vis.binds)
      .all();
    drawingRevisions = r.results;
  }
  if (sections.includes('drawing_comments')) {
    const r = await db
      .prepare(
        `SELECT m.id, m.text, m.due_date, m.assignee_id, m.updated_at, s.id AS sheet_id, s.number, p.id AS project_id, p.name AS project_name, u.name AS assignee_name,
                (SELECT COUNT(*) FROM markup_comments mc WHERE mc.markup_id = m.id AND mc.deleted_at IS NULL) AS comment_count
           FROM markups m JOIN drawing_sheets s ON s.id = m.sheet_id AND s.deleted_at IS NULL AND s.current_revision_id = m.revision_id
           JOIN projects p ON p.id = m.project_id LEFT JOIN users u ON u.id = m.assignee_id
          WHERE m.type = 'issue' AND m.status = 'open' AND m.visibility = 'shared' AND m.deleted_at IS NULL AND p.status != 'archived' AND ${vis.sql}
          ORDER BY (m.assignee_id = ?) DESC, m.due_date IS NULL, m.due_date, m.updated_at DESC LIMIT 10`,
      )
      .bind(...vis.binds, user.id)
      .all();
    drawingIssues = r.results;
  }

  const droneDatasets = sections.includes('drone_uploads') ? await latestDroneDatasets(db, vis.sql, vis.binds) : [];
  const crew = sections.includes('crew_today') ? await crewToday(c.env, user) : null;
  const equipment = sections.includes('equipment') ? await equipmentSummary(c.env, user) : null;
  const safety = sections.includes('safety') ? await safetySummary(c.env, user) : null;
  const dailyReports = sections.includes('daily_reports') ? await recentDailyReports(c.env, user) : [];

  return c.json({
    sections,
    generatedAt: new Date().toISOString(),
    kpis: {
      activeProjects: active.length,
      totalProjects: projRows.length,
      averageProgress: Math.round(avg),
      behindSchedule: projRows.filter((p) => p.behind_schedule).length,
      deadlinesNext30: allDeadlines.length,
      overdueItems: allDeadlines.filter((d) => d.overdue).length,
    },
    projects: projRows,
    deadlines: allDeadlines,
    activity: activity.results,
    approvals,
    drawingRevisions,
    drawingIssues,
    droneDatasets,
    crew,
    equipment,
    safety,
    dailyReports,
  });
});
