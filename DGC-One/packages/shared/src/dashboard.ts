import type { Permission } from './permissions';

/**
 * Dashboard sections. Each section lists the permission needed to see it; the
 * server additionally filters by per-role visibility configured by admins.
 * `available` is false for sections whose module has not been built yet, so the
 * dashboard never shows invented numbers.
 */
export interface DashboardWidgetDef {
  key: string;
  title: string;
  permission: Permission;
  available: boolean;
  phase: number;
}

export const DASHBOARD_WIDGETS: DashboardWidgetDef[] = [
  { key: 'kpis', title: 'Company Overview', permission: 'dashboard.view', available: true, phase: 1 },
  { key: 'projects_progress', title: 'Project Progress', permission: 'dashboard.view', available: true, phase: 1 },
  { key: 'behind_schedule', title: 'Projects Behind Schedule', permission: 'dashboard.view', available: true, phase: 1 },
  { key: 'deadlines', title: 'Upcoming Deadlines', permission: 'dashboard.view', available: true, phase: 1 },
  { key: 'activity', title: 'Recent Activity', permission: 'dashboard.view', available: true, phase: 1 },
  { key: 'approvals', title: 'Pending Approvals', permission: 'dashboard.view', available: true, phase: 1 },
  { key: 'crew_today', title: 'Employees Working Today', permission: 'schedule.view', available: false, phase: 6 },
  { key: 'equipment', title: 'Equipment Status', permission: 'equipment.view', available: false, phase: 6 },
  { key: 'safety', title: 'Safety Alerts', permission: 'safety.view', available: false, phase: 6 },
  { key: 'daily_reports', title: 'Recent Daily Reports', permission: 'daily_reports.view', available: false, phase: 6 },
  { key: 'drawing_revisions', title: 'Recent Drawing Revisions', permission: 'drawings.view', available: false, phase: 3 },
  { key: 'drawing_comments', title: 'Unresolved Drawing Comments', permission: 'drawings.view', available: false, phase: 3 },
  { key: 'drone_uploads', title: 'Latest Drone Mapping', permission: 'drone.view', available: false, phase: 4 },
  { key: 'weather', title: 'Job-Site Weather', permission: 'weather.view', available: false, phase: 8 },
  { key: 'ai_summary', title: 'AI Project Summary', permission: 'ai.use', available: false, phase: 8 },
];
