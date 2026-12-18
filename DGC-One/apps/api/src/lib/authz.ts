import { ALL_PERMISSIONS, PROJECT_ROLE_GRANTS, type Permission, type ProjectRole } from '@dgc/shared';
import type { AuthUser } from '../env';
import { HttpError } from './util';

const VALID = new Set<string>(ALL_PERMISSIONS);

interface UserRow {
  id: string;
  email: string;
  name: string;
  title: string | null;
  department: string | null;
  role_id: string;
  role_key: string;
  role_name: string;
  subcontractor_id: string | null;
  mfa_enabled: number;
  photo_key: string | null;
  status: string;
}

/** Load a user's effective company-level permissions: role permissions + user overrides. */
export async function loadAuthUser(db: D1Database, userId: string): Promise<AuthUser | null> {
  const row = await db
    .prepare(
      `SELECT u.id, u.email, u.name, u.title, u.department, u.role_id, r.key AS role_key, r.name AS role_name,
              u.subcontractor_id, u.mfa_enabled, u.photo_key, u.status
         FROM users u JOIN roles r ON r.id = u.role_id
        WHERE u.id = ?`,
    )
    .bind(userId)
    .first<UserRow>();
  if (!row || row.status !== 'active') return null;

  const [rolePerms, overrides] = await db.batch([
    db.prepare('SELECT permission FROM role_permissions WHERE role_id = ?').bind(row.role_id),
    db.prepare('SELECT permission, effect FROM user_permission_overrides WHERE user_id = ?').bind(row.id),
  ]);
  const perms = new Set<Permission>();
  for (const r of rolePerms.results as { permission: string }[]) if (VALID.has(r.permission)) perms.add(r.permission as Permission);
  for (const o of overrides.results as { permission: string; effect: string }[]) {
    if (!VALID.has(o.permission)) continue;
    if (o.effect === 'allow') perms.add(o.permission as Permission);
    else perms.delete(o.permission as Permission);
  }

  return {
    id: row.id,
    email: row.email,
    name: row.name,
    title: row.title,
    department: row.department,
    roleId: row.role_id,
    roleKey: row.role_key,
    roleName: row.role_name,
    isSubcontractor: row.role_key === 'subcontractor' || !!row.subcontractor_id,
    subcontractorId: row.subcontractor_id,
    mfaEnabled: !!row.mfa_enabled,
    photoKey: row.photo_key,
    permissions: perms,
  };
}

export function has(user: AuthUser, p: Permission): boolean {
  return user.permissions.has(p);
}

export function requirePerm(user: AuthUser, p: Permission): void {
  if (!user.permissions.has(p)) throw new HttpError(403, 'You do not have permission to do that.', 'forbidden');
}

export interface ProjectAccess {
  projectId: string;
  member: boolean;
  projectRole: ProjectRole | null;
  permissions: Set<Permission>;
}

/**
 * Resolve a user's access to a project. Users with projects.view_all can see every
 * project (except subcontractors, who are always limited to assigned projects).
 * Inside a project, the project role can grant additional permissions.
 * Throws 404 (not 403) when the user cannot see the project, so project existence is not leaked.
 */
export async function projectAccess(db: D1Database, user: AuthUser, projectId: string): Promise<ProjectAccess> {
  const row = await db
    .prepare(
      `SELECT p.id, m.project_role
         FROM projects p LEFT JOIN project_members m ON m.project_id = p.id AND m.user_id = ?
        WHERE p.id = ?`,
    )
    .bind(user.id, projectId)
    .first<{ id: string; project_role: string | null }>();
  if (!row) throw new HttpError(404, 'Project not found.', 'not_found');
  const member = row.project_role !== null;
  const canSeeAll = has(user, 'projects.view_all') && !user.isSubcontractor;
  if (!member && !canSeeAll) throw new HttpError(404, 'Project not found.', 'not_found');

  const perms = new Set(user.permissions);
  const pr = (row.project_role ?? null) as ProjectRole | null;
  if (pr && PROJECT_ROLE_GRANTS[pr] && !user.isSubcontractor) {
    for (const p of PROJECT_ROLE_GRANTS[pr]) perms.add(p);
  }
  return { projectId, member, projectRole: pr, permissions: perms };
}

export function requireProjectPerm(access: ProjectAccess, p: Permission) {
  if (!access.permissions.has(p)) throw new HttpError(403, 'You do not have permission to do that on this project.', 'forbidden');
}

/** SQL fragment + binds restricting a `projects p` query to projects visible to the user. */
export function visibleProjectsClause(user: AuthUser): { sql: string; binds: unknown[] } {
  if (has(user, 'projects.view_all') && !user.isSubcontractor) return { sql: '1=1', binds: [] };
  return {
    sql: 'p.id IN (SELECT project_id FROM project_members WHERE user_id = ?)',
    binds: [user.id],
  };
}

/**
 * Active users who hold a company-level permission (through their role or an
 * allow override, and not denied by an override). Used to pick notification recipients.
 */
export async function usersWithPermission(db: D1Database, p: Permission, excludeId = ''): Promise<string[]> {
  const rows = await db
    .prepare(
      `SELECT u.id FROM users u
        WHERE u.status = 'active' AND u.id != ?
          AND (EXISTS (SELECT 1 FROM role_permissions rp WHERE rp.role_id = u.role_id AND rp.permission = ?)
               OR EXISTS (SELECT 1 FROM user_permission_overrides o WHERE o.user_id = u.id AND o.permission = ? AND o.effect = 'allow'))
          AND NOT EXISTS (SELECT 1 FROM user_permission_overrides o WHERE o.user_id = u.id AND o.permission = ? AND o.effect = 'deny')
        LIMIT 200`,
    )
    .bind(excludeId, p, p, p)
    .all<{ id: string }>();
  return rows.results.map((r) => r.id);
}
