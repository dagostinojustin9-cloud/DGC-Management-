-- DGC One — core schema (Phase 1)
-- Identity, roles, permissions, sessions, audit, settings, projects, notifications.
-- IDs are application-generated text identifiers (prefix_ + random), timestamps are ISO-8601 UTC strings.

PRAGMA foreign_keys = ON;

CREATE TABLE roles (
  id            TEXT PRIMARY KEY,
  key           TEXT NOT NULL UNIQUE,
  name          TEXT NOT NULL,
  description   TEXT NOT NULL DEFAULT '',
  is_system     INTEGER NOT NULL DEFAULT 0,
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE role_permissions (
  role_id     TEXT NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  permission  TEXT NOT NULL,
  PRIMARY KEY (role_id, permission)
);

CREATE TABLE subcontractors (
  id              TEXT PRIMARY KEY,
  company_name    TEXT NOT NULL,
  trade           TEXT,
  contact_name    TEXT,
  email           TEXT,
  phone           TEXT,
  address         TEXT,
  license_number  TEXT,
  notes           TEXT,
  status          TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive')),
  is_demo         INTEGER NOT NULL DEFAULT 0,
  created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE users (
  id                TEXT PRIMARY KEY,
  email             TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name              TEXT NOT NULL,
  title             TEXT,
  department        TEXT,
  phone             TEXT,
  mobile            TEXT,
  photo_key         TEXT,
  role_id           TEXT NOT NULL REFERENCES roles(id),
  status            TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive','invited')),
  password_hash     TEXT,                 -- NULL for SSO-only accounts
  must_change_password INTEGER NOT NULL DEFAULT 0,
  mfa_secret        TEXT,                 -- base32 TOTP secret, encrypted at rest (see lib/crypto.ts)
  mfa_enabled       INTEGER NOT NULL DEFAULT 0,
  entra_oid         TEXT UNIQUE,          -- Microsoft Entra ID object id when linked
  subcontractor_id  TEXT REFERENCES subcontractors(id),
  hire_date         TEXT,
  employee_number   TEXT,
  hourly_rate_cents INTEGER,              -- restricted: employees.view_sensitive
  emergency_contact_name  TEXT,           -- restricted: employees.view_sensitive
  emergency_contact_phone TEXT,           -- restricted
  emergency_contact_relation TEXT,        -- restricted
  failed_logins     INTEGER NOT NULL DEFAULT 0,
  locked_until      TEXT,
  is_demo           INTEGER NOT NULL DEFAULT 0,
  last_login_at     TEXT,
  created_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_users_role ON users(role_id);
CREATE INDEX idx_users_status ON users(status);

-- Per-user permission overrides (allow adds, deny removes) on top of the role.
CREATE TABLE user_permission_overrides (
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  permission  TEXT NOT NULL,
  effect      TEXT NOT NULL CHECK (effect IN ('allow','deny')),
  PRIMARY KEY (user_id, permission)
);

CREATE TABLE sessions (
  id            TEXT PRIMARY KEY,           -- SHA-256 hash of the cookie token (token itself is never stored)
  user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at    TEXT NOT NULL,
  last_seen_at  TEXT NOT NULL,
  expires_at    TEXT NOT NULL,
  idle_expires_at TEXT NOT NULL,
  mfa_verified  INTEGER NOT NULL DEFAULT 0,
  ip            TEXT,
  user_agent    TEXT,
  client        TEXT NOT NULL DEFAULT 'web',  -- web | desktop | pwa
  revoked_at    TEXT
);
CREATE INDEX idx_sessions_user ON sessions(user_id);

CREATE TABLE login_history (
  id          TEXT PRIMARY KEY,
  user_id     TEXT REFERENCES users(id) ON DELETE SET NULL,
  email       TEXT NOT NULL,
  success     INTEGER NOT NULL,
  reason      TEXT,
  ip          TEXT,
  user_agent  TEXT,
  created_at  TEXT NOT NULL
);
CREATE INDEX idx_login_history_user ON login_history(user_id, created_at);
CREATE INDEX idx_login_history_created ON login_history(created_at);

CREATE TABLE audit_log (
  id           TEXT PRIMARY KEY,
  actor_id     TEXT REFERENCES users(id) ON DELETE SET NULL,
  action       TEXT NOT NULL,          -- e.g. project.create, user.deactivate
  entity_type  TEXT NOT NULL,
  entity_id    TEXT,
  project_id   TEXT,
  summary      TEXT NOT NULL,          -- human-readable line for activity feeds
  details      TEXT,                   -- JSON
  ip           TEXT,
  created_at   TEXT NOT NULL
);
CREATE INDEX idx_audit_created ON audit_log(created_at);
CREATE INDEX idx_audit_entity ON audit_log(entity_type, entity_id);
CREATE INDEX idx_audit_project ON audit_log(project_id, created_at);

CREATE TABLE rate_limits (
  key          TEXT PRIMARY KEY,
  window_start INTEGER NOT NULL,       -- epoch seconds
  count        INTEGER NOT NULL
);

CREATE TABLE settings (
  key         TEXT PRIMARY KEY,
  value       TEXT NOT NULL,           -- JSON
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_by  TEXT
);

-- Which dashboard sections each role sees (absent row = default visible).
CREATE TABLE dashboard_role_widgets (
  role_id     TEXT NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  widget_key  TEXT NOT NULL,
  visible     INTEGER NOT NULL,
  position    INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (role_id, widget_key)
);

CREATE TABLE notifications (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type        TEXT NOT NULL,
  title       TEXT NOT NULL,
  body        TEXT,
  link        TEXT,
  read_at     TEXT,
  created_at  TEXT NOT NULL
);
CREATE INDEX idx_notifications_user ON notifications(user_id, read_at, created_at);

-- Projects -----------------------------------------------------------------

CREATE TABLE projects (
  id                  TEXT PRIMARY KEY,
  number              TEXT UNIQUE,            -- company job number, e.g. 2026-014
  name                TEXT NOT NULL,
  description         TEXT,
  address             TEXT,
  city                TEXT,
  state               TEXT,
  zip                 TEXT,
  latitude            REAL,
  longitude           REAL,
  client_name         TEXT,
  cover_photo_key     TEXT,
  project_manager_id  TEXT REFERENCES users(id),
  superintendent_id   TEXT REFERENCES users(id),
  start_date          TEXT,
  estimated_completion_date TEXT,
  actual_completion_date    TEXT,
  budget_cents        INTEGER,
  status              TEXT NOT NULL DEFAULT 'planning'
                      CHECK (status IN ('planning','active','on_hold','completed','archived')),
  progress_percent    REAL NOT NULL DEFAULT 0,    -- reported actual progress
  is_demo             INTEGER NOT NULL DEFAULT 0,
  created_by          TEXT REFERENCES users(id),
  created_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  archived_at         TEXT
);
CREATE INDEX idx_projects_status ON projects(status);

CREATE TABLE project_members (
  project_id    TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_role  TEXT NOT NULL DEFAULT 'member',
  added_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (project_id, user_id)
);
CREATE INDEX idx_project_members_user ON project_members(user_id);

CREATE TABLE project_subcontractors (
  project_id        TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  subcontractor_id  TEXT NOT NULL REFERENCES subcontractors(id) ON DELETE CASCADE,
  scope             TEXT,
  start_date        TEXT,
  end_date          TEXT,
  PRIMARY KEY (project_id, subcontractor_id)
);

CREATE TABLE milestones (
  id           TEXT PRIMARY KEY,
  project_id   TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name         TEXT NOT NULL,
  due_date     TEXT NOT NULL,
  completed_at TEXT,
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_milestones_project ON milestones(project_id, due_date);

-- Tasks double as schedule activities for the Gantt chart.
CREATE TABLE tasks (
  id               TEXT PRIMARY KEY,
  project_id       TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  parent_id        TEXT REFERENCES tasks(id) ON DELETE CASCADE,
  name             TEXT NOT NULL,
  description      TEXT,
  assignee_id      TEXT REFERENCES users(id),
  start_date       TEXT,             -- planned
  end_date         TEXT,             -- planned
  actual_start     TEXT,
  actual_end       TEXT,
  percent_complete REAL NOT NULL DEFAULT 0,
  status           TEXT NOT NULL DEFAULT 'not_started'
                   CHECK (status IN ('not_started','in_progress','blocked','done')),
  priority         TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('low','normal','high','critical')),
  depends_on       TEXT,             -- JSON array of task ids (finish-to-start)
  sort_order       INTEGER NOT NULL DEFAULT 0,
  created_by       TEXT REFERENCES users(id),
  created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX idx_tasks_project ON tasks(project_id, sort_order);
CREATE INDEX idx_tasks_assignee ON tasks(assignee_id, status);
CREATE INDEX idx_tasks_end ON tasks(end_date);
