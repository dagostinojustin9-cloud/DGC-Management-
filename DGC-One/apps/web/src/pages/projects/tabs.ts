import type { Permission } from '@dgc/shared';
import { lazy, type ComponentType } from 'react';
import type { ProjectDetail } from './ProjectPage';

/** Project tabs contributed by modules (documents, drawings, drone maps…). Loaded on demand. */
export interface ProjectTab {
  path: string;
  label: string;
  perm?: Permission;
  component: ComponentType<{ data: ProjectDetail }>;
}

export const PROJECT_TABS: ProjectTab[] = [
  { path: 'messages', label: 'Messages', perm: 'messages.use', component: lazy(() => import('../messages/ProjectMessagesTab')) },
  { path: 'drawings', label: 'Drawings', perm: 'drawings.view', component: lazy(() => import('../drawings/DrawingsTab')) },
  { path: 'drone', label: 'Drone Maps', perm: 'drone.view', component: lazy(() => import('../drone/DroneTab')) },
  { path: 'daily-reports', label: 'Daily Reports', perm: 'daily_reports.view', component: lazy(() => import('../dailyReports/DailyReportsTab')) },
  { path: 'documents', label: 'Documents', perm: 'documents.view', component: lazy(() => import('../documents/ProjectDocumentsTab')) },
];
