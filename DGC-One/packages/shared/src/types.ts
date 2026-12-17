import type { Permission, RoleKey } from './permissions';

export type ID = string;

export interface CurrentUser {
  id: ID;
  email: string;
  name: string;
  title: string | null;
  department: string | null;
  role: { id: ID; key: RoleKey | string; name: string };
  permissions: Permission[];
  photoUrl: string | null;
  mfaEnabled: boolean;
  isSubcontractor: boolean;
}

export type ProjectStatus = 'planning' | 'active' | 'on_hold' | 'completed' | 'archived';

export const PROJECT_STATUS_LABELS: Record<ProjectStatus, string> = {
  planning: 'Planning',
  active: 'Active',
  on_hold: 'On Hold',
  completed: 'Completed',
  archived: 'Archived',
};

export interface ApiError {
  error: string;
  code?: string;
  details?: unknown;
}

export interface Paged<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}
