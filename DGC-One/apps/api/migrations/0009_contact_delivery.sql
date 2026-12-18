-- Phase 7: email / text-message delivery of notifications, per-user preferences, outbox.
-- Delivery is OFF until an administrator configures a provider (Settings → Email & text).

-- Per-user delivery preferences. Absent row = defaults (email: important, text: off).
CREATE TABLE notification_prefs (
  user_id     TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  email_mode  TEXT NOT NULL DEFAULT 'important' CHECK (email_mode IN ('off','important','all')),
  sms_mode    TEXT NOT NULL DEFAULT 'off' CHECK (sms_mode IN ('off','important','all')),
  sms_number  TEXT,                       -- overrides users.mobile for texts when set
  updated_at  TEXT NOT NULL
);

-- 0 = not yet considered for email/text delivery. Existing notifications are marked done so
-- turning a provider on later never floods people with old alerts.
ALTER TABLE notifications ADD COLUMN delivery_checked INTEGER NOT NULL DEFAULT 0;
UPDATE notifications SET delivery_checked = 1;
CREATE INDEX idx_notifications_delivery ON notifications(delivery_checked, created_at);

-- Every email / text the system tried (or would have tried) to send.
CREATE TABLE notification_outbox (
  id              TEXT PRIMARY KEY,
  notification_id TEXT REFERENCES notifications(id) ON DELETE SET NULL,
  user_id         TEXT REFERENCES users(id) ON DELETE SET NULL,
  channel         TEXT NOT NULL CHECK (channel IN ('email','sms')),
  to_address      TEXT NOT NULL,
  subject         TEXT,
  body            TEXT NOT NULL,
  status          TEXT NOT NULL CHECK (status IN ('sent','failed','not_configured')),
  provider        TEXT,
  error           TEXT,
  created_at      TEXT NOT NULL,
  sent_at         TEXT
);
CREATE INDEX idx_outbox_created ON notification_outbox(created_at);
CREATE INDEX idx_outbox_user ON notification_outbox(user_id, created_at);

-- Outside people on a project (owner's rep, architect, engineer, inspector, supplier…).
CREATE TABLE project_contacts (
  id          TEXT PRIMARY KEY,
  project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  company     TEXT,
  role        TEXT NOT NULL DEFAULT 'other',
  email       TEXT,
  phone       TEXT,
  mobile      TEXT,
  notes       TEXT,
  is_demo     INTEGER NOT NULL DEFAULT 0,
  created_by  TEXT REFERENCES users(id),
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);
CREATE INDEX idx_project_contacts ON project_contacts(project_id, name);

-- Demo contacts are added by scripts/seed.ts (projects do not exist yet when migrations run).
