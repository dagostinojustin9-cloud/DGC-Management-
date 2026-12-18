-- Phase 6: equipment, crew scheduling, time off, timesheets, daily reports, safety.

-- Equipment and vehicles ------------------------------------------------------

CREATE TABLE equipment (
  id             TEXT PRIMARY KEY,
  asset_tag      TEXT NOT NULL UNIQUE,          -- printed on the QR label, e.g. EX-014
  name           TEXT NOT NULL,
  category       TEXT NOT NULL CHECK (category IN ('heavy','vehicle','trailer','tool','generator','lift','other')),
  make           TEXT,
  model          TEXT,
  year           INTEGER,
  serial_number  TEXT,
  plate          TEXT,
  status         TEXT NOT NULL DEFAULT 'available'
                 CHECK (status IN ('available','in_use','maintenance','out_of_service','retired')),
  project_id     TEXT REFERENCES projects(id),  -- current location (NULL = yard/shop)
  assigned_to    TEXT REFERENCES users(id),     -- who currently has it checked out
  hours          REAL,                          -- engine hour meter
  odometer       REAL,                          -- miles
  service_interval_hours REAL,
  registration_expires_on TEXT,
  insurance_expires_on    TEXT,
  photo_file_id  TEXT REFERENCES files(id),
  notes          TEXT,
  is_demo        INTEGER NOT NULL DEFAULT 0,
  created_by     TEXT REFERENCES users(id),
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL,
  deleted_at     TEXT
);
CREATE INDEX idx_equipment_project ON equipment(project_id);
CREATE INDEX idx_equipment_status ON equipment(status);

-- Usage log: check-out/in, moves, pre-use inspections, meter readings, status changes.
CREATE TABLE equipment_events (
  id            TEXT PRIMARY KEY,
  equipment_id  TEXT NOT NULL REFERENCES equipment(id) ON DELETE CASCADE,
  type          TEXT NOT NULL CHECK (type IN ('check_out','check_in','inspection','meter','status','move','note')),
  project_id    TEXT REFERENCES projects(id),
  user_id       TEXT REFERENCES users(id),
  hours         REAL,
  odometer      REAL,
  condition     TEXT CHECK (condition IN ('ok','issue')),
  checklist     TEXT,                           -- JSON [{label, ok}] for pre-use inspections
  status        TEXT,                           -- new status for 'status' events
  notes         TEXT,
  created_at    TEXT NOT NULL
);
CREATE INDEX idx_equipment_events ON equipment_events(equipment_id, created_at);

CREATE TABLE equipment_maintenance (
  id            TEXT PRIMARY KEY,
  equipment_id  TEXT NOT NULL REFERENCES equipment(id) ON DELETE CASCADE,
  kind          TEXT NOT NULL CHECK (kind IN ('service','repair','inspection')),
  title         TEXT NOT NULL,
  due_on        TEXT,
  due_hours     REAL,
  status        TEXT NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled','done','cancelled')),
  completed_on  TEXT,
  completed_by  TEXT REFERENCES users(id),
  hours_at      REAL,
  cost_cents    INTEGER,
  vendor        TEXT,
  notes         TEXT,
  created_by    TEXT REFERENCES users(id),
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);
CREATE INDEX idx_equipment_maint ON equipment_maintenance(equipment_id, status);
CREATE INDEX idx_equipment_maint_due ON equipment_maintenance(status, due_on);

CREATE TABLE equipment_reservations (
  id            TEXT PRIMARY KEY,
  equipment_id  TEXT NOT NULL REFERENCES equipment(id) ON DELETE CASCADE,
  project_id    TEXT NOT NULL REFERENCES projects(id),
  requested_by  TEXT NOT NULL REFERENCES users(id),
  start_date    TEXT NOT NULL,
  end_date      TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'requested' CHECK (status IN ('requested','approved','declined','cancelled')),
  notes         TEXT,
  decided_by    TEXT REFERENCES users(id),
  decided_at    TEXT,
  decision_note TEXT,
  created_at    TEXT NOT NULL
);
CREATE INDEX idx_equipment_res ON equipment_reservations(equipment_id, start_date);

-- Crew scheduling and time off -------------------------------------------------

CREATE TABLE crew_assignments (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id  TEXT NOT NULL REFERENCES projects(id),
  work_date   TEXT NOT NULL,
  start_time  TEXT NOT NULL,          -- HH:MM, company local time
  end_time    TEXT NOT NULL,
  role        TEXT,                   -- e.g. Operator, Carpenter
  notes       TEXT,
  created_by  TEXT REFERENCES users(id),
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
CREATE INDEX idx_crew_date ON crew_assignments(work_date, project_id);
CREATE INDEX idx_crew_user ON crew_assignments(user_id, work_date);

CREATE TABLE time_off_requests (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type          TEXT NOT NULL CHECK (type IN ('vacation','sick','personal','unpaid','other')),
  start_date    TEXT NOT NULL,
  end_date      TEXT NOT NULL,
  hours         REAL,
  reason        TEXT,
  status        TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','denied','cancelled')),
  decided_by    TEXT REFERENCES users(id),
  decided_at    TEXT,
  decision_note TEXT,
  created_at    TEXT NOT NULL
);
CREATE INDEX idx_time_off_user ON time_off_requests(user_id, start_date);
CREATE INDEX idx_time_off_status ON time_off_requests(status, start_date);

-- Timesheets ------------------------------------------------------------------

CREATE TABLE time_entries (
  id             TEXT PRIMARY KEY,
  user_id        TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id     TEXT REFERENCES projects(id),
  work_date      TEXT NOT NULL,                 -- company local date
  clock_in       TEXT NOT NULL,                 -- ISO timestamp
  clock_out      TEXT,                          -- NULL while clocked in
  break_minutes  INTEGER NOT NULL DEFAULT 0,
  hours          REAL,                          -- computed by the server
  cost_code      TEXT,
  notes          TEXT,
  source         TEXT NOT NULL CHECK (source IN ('clock','manual')),
  status         TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','submitted','approved','rejected')),
  submitted_at   TEXT,
  approved_by    TEXT REFERENCES users(id),
  approved_at    TEXT,
  reject_reason  TEXT,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL,
  deleted_at     TEXT
);
CREATE INDEX idx_time_user ON time_entries(user_id, work_date);
CREATE INDEX idx_time_status ON time_entries(status, work_date);
-- At most one open clock-in per person.
CREATE UNIQUE INDEX uq_time_open ON time_entries(user_id) WHERE clock_out IS NULL AND deleted_at IS NULL;

-- Daily reports ---------------------------------------------------------------

CREATE TABLE daily_reports (
  id              TEXT PRIMARY KEY,
  project_id      TEXT NOT NULL REFERENCES projects(id),
  report_date     TEXT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','submitted','approved','rejected')),
  weather         TEXT,          -- JSON {conditions, high, low, precipitation, wind, impact}
  work_summary    TEXT,
  delays          TEXT,
  visitors        TEXT,
  safety_notes    TEXT,
  deliveries      TEXT,
  created_by      TEXT REFERENCES users(id),
  submitted_by    TEXT REFERENCES users(id),
  submitted_at    TEXT,
  approved_by     TEXT REFERENCES users(id),
  approved_at     TEXT,
  reject_reason   TEXT,
  version         INTEGER NOT NULL DEFAULT 1,
  is_demo         INTEGER NOT NULL DEFAULT 0,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL,
  deleted_at      TEXT
);
CREATE UNIQUE INDEX uq_daily_report ON daily_reports(project_id, report_date) WHERE deleted_at IS NULL;
CREATE INDEX idx_daily_reports_date ON daily_reports(report_date);

CREATE TABLE daily_report_labor (
  id                TEXT PRIMARY KEY,
  report_id         TEXT NOT NULL REFERENCES daily_reports(id) ON DELETE CASCADE,
  user_id           TEXT REFERENCES users(id),
  subcontractor_id  TEXT REFERENCES subcontractors(id),
  name              TEXT NOT NULL,              -- person, crew or company
  trade             TEXT,
  workers           INTEGER NOT NULL DEFAULT 1,
  hours             REAL NOT NULL DEFAULT 0,
  notes             TEXT,
  sort_order        INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_drl_report ON daily_report_labor(report_id);

CREATE TABLE daily_report_equipment (
  id            TEXT PRIMARY KEY,
  report_id     TEXT NOT NULL REFERENCES daily_reports(id) ON DELETE CASCADE,
  equipment_id  TEXT REFERENCES equipment(id),
  name          TEXT NOT NULL,
  hours         REAL NOT NULL DEFAULT 0,
  idle          INTEGER NOT NULL DEFAULT 0,
  notes         TEXT,
  sort_order    INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_dre_report ON daily_report_equipment(report_id);

CREATE TABLE daily_report_photos (
  id          TEXT PRIMARY KEY,
  report_id   TEXT NOT NULL REFERENCES daily_reports(id) ON DELETE CASCADE,
  file_id     TEXT NOT NULL REFERENCES files(id),
  caption     TEXT,
  sort_order  INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_drp_report ON daily_report_photos(report_id);
CREATE INDEX idx_drp_file ON daily_report_photos(file_id);

-- Safety ----------------------------------------------------------------------

CREATE TABLE safety_inspections (
  id            TEXT PRIMARY KEY,
  project_id    TEXT NOT NULL REFERENCES projects(id),
  template      TEXT NOT NULL,                  -- key from the shared template list
  title         TEXT NOT NULL,
  inspected_on  TEXT NOT NULL,
  inspector_id  TEXT REFERENCES users(id),
  items         TEXT NOT NULL,                  -- JSON [{label, result: pass|fail|na, note}]
  passed        INTEGER NOT NULL DEFAULT 0,
  failed        INTEGER NOT NULL DEFAULT 0,
  notes         TEXT,
  created_at    TEXT NOT NULL,
  deleted_at    TEXT
);
CREATE INDEX idx_safety_insp ON safety_inspections(project_id, inspected_on);

CREATE TABLE safety_incidents (
  id                 TEXT PRIMARY KEY,
  number             INTEGER NOT NULL,
  project_id         TEXT NOT NULL REFERENCES projects(id),
  kind               TEXT NOT NULL CHECK (kind IN ('incident','near_miss','hazard')),
  severity           TEXT NOT NULL CHECK (severity IN ('low','medium','high','critical')),
  occurred_at        TEXT NOT NULL,
  location           TEXT,
  description        TEXT NOT NULL,
  immediate_action   TEXT,
  -- Sensitive: only the reporter and safety.view_sensitive users see these.
  injured_name       TEXT,
  injury_details     TEXT,
  treatment          TEXT,
  witnesses          TEXT,
  recordable         INTEGER NOT NULL DEFAULT 0,
  anonymous          INTEGER NOT NULL DEFAULT 0,
  reported_by        TEXT REFERENCES users(id),
  status             TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','investigating','closed')),
  root_cause         TEXT,
  closed_by          TEXT REFERENCES users(id),
  closed_at          TEXT,
  created_at         TEXT NOT NULL,
  updated_at         TEXT NOT NULL,
  deleted_at         TEXT
);
CREATE INDEX idx_safety_incidents ON safety_incidents(project_id, occurred_at);

CREATE TABLE safety_actions (
  id            TEXT PRIMARY KEY,
  project_id    TEXT NOT NULL REFERENCES projects(id),
  source_type   TEXT CHECK (source_type IN ('inspection','incident')),
  source_id     TEXT,
  title         TEXT NOT NULL,
  details       TEXT,
  assignee_id   TEXT REFERENCES users(id),
  due_date      TEXT,
  status        TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','done','verified')),
  completed_by  TEXT REFERENCES users(id),
  completed_at  TEXT,
  completion_note TEXT,
  verified_by   TEXT REFERENCES users(id),
  verified_at   TEXT,
  created_by    TEXT REFERENCES users(id),
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL,
  deleted_at    TEXT
);
CREATE INDEX idx_safety_actions ON safety_actions(project_id, status);
CREATE INDEX idx_safety_actions_assignee ON safety_actions(assignee_id, status);

CREATE TABLE toolbox_talks (
  id            TEXT PRIMARY KEY,
  project_id    TEXT NOT NULL REFERENCES projects(id),
  held_on       TEXT NOT NULL,
  topic         TEXT NOT NULL,
  presenter_id  TEXT REFERENCES users(id),
  notes         TEXT,
  attendees     TEXT NOT NULL,                  -- JSON [{userId?, name}]
  created_by    TEXT REFERENCES users(id),
  created_at    TEXT NOT NULL,
  deleted_at    TEXT
);
CREATE INDEX idx_toolbox ON toolbox_talks(project_id, held_on);
