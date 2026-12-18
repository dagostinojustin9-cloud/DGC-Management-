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

// Order = order on the dashboard. Project management first; workforce details last.
export const DASHBOARD_WIDGETS: DashboardWidgetDef[] = [
  { key: 'kpis', title: 'Company Overview', permission: 'dashboard.view', available: true, phase: 1 },
  { key: 'projects_progress', title: 'Project Progress', permission: 'dashboard.view', available: true, phase: 1 },
  { key: 'approvals', title: 'Pending Approvals', permission: 'dashboard.view', available: true, phase: 1 },
  { key: 'messages', title: 'Recent Messages', permission: 'messages.use', available: true, phase: 7 },
  { key: 'behind_schedule', title: 'Projects Behind Schedule', permission: 'dashboard.view', available: true, phase: 1 },
  { key: 'deadlines', title: 'Upcoming Deadlines', permission: 'dashboard.view', available: true, phase: 1 },
  { key: 'drawing_comments', title: 'Unresolved Drawing Comments', permission: 'drawings.view', available: true, phase: 3 },
  { key: 'drawing_revisions', title: 'Recent Drawing Revisions', permission: 'drawings.view', available: true, phase: 3 },
  { key: 'daily_reports', title: 'Recent Daily Reports', permission: 'daily_reports.view', available: true, phase: 6 },
  { key: 'safety', title: 'Safety Alerts', permission: 'safety.view', available: true, phase: 6 },
  { key: 'activity', title: 'Recent Activity', permission: 'dashboard.view', available: true, phase: 1 },
  { key: 'drone_uploads', title: 'Latest Drone Mapping', permission: 'drone.view', available: true, phase: 4 },
  { key: 'equipment', title: 'Equipment Status', permission: 'equipment.view', available: true, phase: 6 },
  { key: 'crew_today', title: 'Crew On Site Today', permission: 'schedule.view', available: true, phase: 6 },
  { key: 'weather', title: 'Job-Site Weather', permission: 'weather.view', available: false, phase: 8 },
  { key: 'ai_summary', title: 'AI Project Summary', permission: 'ai.use', available: false, phase: 8 },
];
