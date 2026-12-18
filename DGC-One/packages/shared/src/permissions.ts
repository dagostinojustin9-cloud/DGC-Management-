/**
 * Permission catalogue for DGC One.
 *
 * Permissions are enforced on the server (apps/api). The web client only uses
 * them to decide what to display; hiding a button is never the security control.
 */

export const PERMISSIONS = {
  // Dashboard
  'dashboard.view': 'View the company dashboard',
  'dashboard.configure': 'Configure dashboard sections for roles',

  // Projects
  'projects.view_all': 'View every project (otherwise only assigned projects)',
  'projects.create': 'Create projects',
  'projects.edit': 'Edit project details, tasks, milestones and schedule',
  'projects.archive': 'Archive and restore projects',
  'projects.manage_members': 'Assign employees and subcontractors to projects',
  'projects.view_budget': 'View project budgets and financial information',

  // Employees
  'employees.view': 'View the employee directory',
  'employees.manage': 'Create and edit employee profiles',
  'employees.view_sensitive': 'View emergency contacts and restricted HR fields',

  // Documents
  'documents.view': 'View documents in authorized projects',
  'documents.upload': 'Upload documents',
  'documents.manage': 'Move, rename and delete documents and folders',
  'documents.approve': 'Approve documents',

  // Drawings
  'drawings.view': 'View construction drawings',
  'drawings.upload': 'Upload drawings and new revisions',
  'drawings.markup': 'Create markups and comments on drawings',
  'drawings.approve_markups': 'Approve markups as official',
  'drawings.approve_revisions': 'Approve drawing revisions as current',

  // Drone mapping
  'drone.view': 'View drone maps and 3D models',
  'drone.upload': 'Create and upload drone mapping sessions',
  'drone.publish': 'Publish drone mapping sessions',
  'drone.annotate': 'Create 3D annotations and comments',
  'drone.measure': 'Create and save measurements',

  // Field operations
  'equipment.view': 'View equipment',
  'equipment.manage': 'Manage equipment, maintenance and reservations',
  'schedule.view': 'View employee schedules',
  'schedule.manage': 'Assign employees to projects and shifts',
  'timesheets.self': 'Clock in/out and submit own timesheets',
  'timesheets.approve': 'Approve employee timesheets',
  'timesheets.crew': 'Clock a crew in and out (foremen and supervisors)',
  'daily_reports.view': 'View daily reports',
  'daily_reports.submit': 'Submit daily reports',
  'daily_reports.approve': 'Approve or reject daily reports',
  'safety.view': 'View safety information',
  'safety.submit': 'Submit inspections, incidents and near misses',
  'safety.manage': 'Manage safety programs and corrective actions',
  'safety.view_sensitive': 'View sensitive incident details',
  'media.view': 'View project photos and videos',
  'media.upload': 'Upload photos and videos',
  'media.manage': 'Manage albums and delete media',

  // Communication & operations
  'messages.use': 'Use internal messaging',
  'announcements.publish': 'Publish company-wide announcements',
  'materials.request': 'Submit material and purchase requests',
  'materials.approve': 'Approve material and purchase requests',
  'subcontractors.view': 'View subcontractor directory',
  'subcontractors.manage': 'Manage subcontractors and their documents',
  'weather.view': 'View job-site weather',
  'weather.configure_alerts': 'Configure weather alerts',
  'ai.use': 'Use AI-assisted summaries (when enabled by the company)',
  'cameras.view': 'View job-site cameras',
  'cameras.manage': 'Connect and manage job-site cameras',
  'it.submit': 'Submit IT support tickets',
  'it.manage': 'Manage IT support tickets',

  // Administration
  'admin.users': 'Create, activate and deactivate accounts',
  'admin.roles': 'Edit role and user permissions',
  'admin.settings': 'Edit company and branding settings',
  'admin.audit': 'View audit logs and login history',
  'admin.system': 'View system health, storage and backups',
} as const;

export type Permission = keyof typeof PERMISSIONS;
export const ALL_PERMISSIONS = Object.keys(PERMISSIONS) as Permission[];

export const PERMISSION_GROUPS: { label: string; prefix: string[] }[] = [
  { label: 'Dashboard', prefix: ['dashboard.'] },
  { label: 'Projects', prefix: ['projects.'] },
  { label: 'Employees & Scheduling', prefix: ['employees.', 'schedule.', 'timesheets.'] },
  { label: 'Documents', prefix: ['documents.'] },
  { label: 'Drawings', prefix: ['drawings.'] },
  { label: 'Drone Mapping', prefix: ['drone.'] },
  { label: 'Field Operations', prefix: ['equipment.', 'daily_reports.', 'safety.', 'media.'] },
  {
    label: 'Communication & Operations',
    prefix: ['messages.', 'announcements.', 'materials.', 'subcontractors.', 'weather.', 'ai.', 'cameras.', 'it.'],
  },
  { label: 'Administration', prefix: ['admin.'] },
];

export type RoleKey =
  | 'owner'
  | 'executive'
  | 'administrator'
  | 'project_manager'
  | 'superintendent'
  | 'foreman'
  | 'estimator'
  | 'accounting'
  | 'employee'
  | 'drone_operator'
  | 'it_admin'
  | 'subcontractor';

const FIELD_BASE: Permission[] = [
  'dashboard.view',
  'employees.view',
  'documents.view',
  'drawings.view',
  'drawings.markup',
  'drone.view',
  'drone.annotate',
  'drone.measure',
  'equipment.view',
  'schedule.view',
  'timesheets.self',
  'daily_reports.view',
  'safety.view',
  'safety.submit',
  'media.view',
  'media.upload',
  'messages.use',
  'materials.request',
  'weather.view',
  'it.submit',
  'subcontractors.view',
];

const MANAGER_EXTRA: Permission[] = [
  'projects.edit',
  'projects.manage_members',
  'projects.view_budget',
  'documents.upload',
  'documents.manage',
  'drawings.upload',
  'drawings.approve_markups',
  'drone.upload',
  'drone.publish',
  'equipment.manage',
  'schedule.manage',
  'timesheets.approve',
  'timesheets.crew',
  'daily_reports.submit',
  'daily_reports.approve',
  'safety.manage',
  'materials.approve',
  'weather.configure_alerts',
  'ai.use',
  'cameras.view',
];

const without = (list: Permission[], remove: Permission[]) => list.filter((p) => !remove.includes(p));
const uniq = (list: Permission[]) => Array.from(new Set(list));

export const DEFAULT_ROLES: { key: RoleKey; name: string; description: string; permissions: Permission[] }[] = [
  {
    key: 'owner',
    name: 'Company Owner',
    description: 'Full access to every part of DGC One.',
    permissions: [...ALL_PERMISSIONS],
  },
  {
    key: 'executive',
    name: 'Executive',
    description: 'Company-wide visibility and approvals. No system administration.',
    permissions: without(ALL_PERMISSIONS, ['admin.roles', 'admin.system', 'it.manage', 'cameras.manage']),
  },
  {
    key: 'administrator',
    name: 'Administrator',
    description: 'Manages accounts, permissions and company settings.',
    permissions: [...ALL_PERMISSIONS],
  },
  {
    key: 'project_manager',
    name: 'Project Manager',
    description: 'Manages assigned projects, schedules, drawings and approvals.',
    permissions: uniq([
      ...FIELD_BASE,
      ...MANAGER_EXTRA,
      'projects.create',
      'projects.archive',
      'drawings.approve_revisions',
      'documents.approve',
      'subcontractors.manage',
      'announcements.publish',
    ]),
  },
  {
    key: 'superintendent',
    name: 'Superintendent',
    description: 'Runs field operations on assigned projects.',
    permissions: uniq([...FIELD_BASE, ...MANAGER_EXTRA, 'safety.view_sensitive']),
  },
  {
    key: 'foreman',
    name: 'Foreman',
    description: 'Leads crews and submits daily reports.',
    permissions: uniq([...FIELD_BASE, 'daily_reports.submit', 'drawings.upload', 'timesheets.crew']),
  },
  {
    key: 'estimator',
    name: 'Estimator',
    description: 'Reviews drawings, documents and budgets for estimating.',
    permissions: uniq([...FIELD_BASE, 'projects.view_all', 'projects.view_budget', 'documents.upload']),
  },
  {
    key: 'accounting',
    name: 'Accounting',
    description: 'Timesheets, purchase approvals and financial documents.',
    permissions: uniq([
      'dashboard.view',
      'projects.view_all',
      'projects.view_budget',
      'employees.view',
      'documents.view',
      'documents.upload',
      'timesheets.self',
      'timesheets.approve',
      'materials.request',
      'materials.approve',
      'subcontractors.view',
      'messages.use',
      'it.submit',
      'weather.view',
    ]),
  },
  {
    key: 'employee',
    name: 'Employee',
    description: 'Standard field or office employee.',
    permissions: FIELD_BASE,
  },
  {
    key: 'drone_operator',
    name: 'Drone Operator',
    description: 'Uploads and publishes drone mapping sessions.',
    permissions: uniq([...FIELD_BASE, 'drone.upload', 'drone.publish']),
  },
  {
    key: 'it_admin',
    name: 'IT Administrator',
    description: 'Manages IT tickets, accounts, sessions and system health.',
    permissions: uniq([
      'dashboard.view',
      'employees.view',
      'messages.use',
      'it.submit',
      'it.manage',
      'admin.users',
      'admin.audit',
      'admin.system',
      'cameras.manage',
      'cameras.view',
      'weather.view',
    ]),
  },
  {
    key: 'subcontractor',
    name: 'Subcontractor',
    description: 'External partner. Sees only assigned projects and shared information.',
    permissions: [
      'dashboard.view',
      'drawings.view',
      'drawings.markup',
      'documents.view',
      'drone.view',
      'daily_reports.view',
      'safety.submit',
      'media.view',
      'messages.use',
      'weather.view',
    ],
  },
];

/** Project-level roles. A user's project role can add permissions inside that project only. */
export const PROJECT_ROLES = {
  project_manager: 'Project Manager',
  superintendent: 'Superintendent',
  foreman: 'Foreman',
  member: 'Team Member',
  subcontractor: 'Subcontractor',
  viewer: 'Viewer',
} as const;
export type ProjectRole = keyof typeof PROJECT_ROLES;

/** Extra permissions granted inside a project by a project role. */
export const PROJECT_ROLE_GRANTS: Record<ProjectRole, Permission[]> = {
  project_manager: [
    'projects.edit',
    'projects.manage_members',
    'projects.view_budget',
    'documents.upload',
    'documents.manage',
    'documents.approve',
    'drawings.upload',
    'drawings.approve_markups',
    'drawings.approve_revisions',
    'daily_reports.submit',
    'daily_reports.approve',
    'drone.upload',
    'drone.publish',
    'media.manage',
  ],
  superintendent: [
    'projects.edit',
    'documents.upload',
    'drawings.upload',
    'drawings.approve_markups',
    'daily_reports.submit',
    'daily_reports.approve',
    'drone.upload',
  ],
  foreman: ['daily_reports.submit', 'documents.upload'],
  member: [],
  subcontractor: [],
  viewer: [],
};
