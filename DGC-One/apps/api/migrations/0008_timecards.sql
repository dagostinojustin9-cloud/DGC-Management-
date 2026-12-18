-- Time cards: breaks, job switching, location at clock in/out, crew clock-in, cost codes.

ALTER TABLE time_entries ADD COLUMN break_started_at TEXT;          -- set while on a break
ALTER TABLE time_entries ADD COLUMN clock_in_lat REAL;
ALTER TABLE time_entries ADD COLUMN clock_in_lng REAL;
ALTER TABLE time_entries ADD COLUMN clock_in_accuracy REAL;         -- metres, as reported by the device
ALTER TABLE time_entries ADD COLUMN clock_in_distance_m REAL;       -- distance from the project location
ALTER TABLE time_entries ADD COLUMN clock_out_lat REAL;
ALTER TABLE time_entries ADD COLUMN clock_out_lng REAL;
ALTER TABLE time_entries ADD COLUMN clock_out_accuracy REAL;
ALTER TABLE time_entries ADD COLUMN clock_out_distance_m REAL;
ALTER TABLE time_entries ADD COLUMN entered_by TEXT REFERENCES users(id);  -- foreman who clocked this person in/out
ALTER TABLE time_entries ADD COLUMN open_reminded_at TEXT;          -- "still clocked in?" reminder sent

CREATE TABLE cost_codes (
  id          TEXT PRIMARY KEY,
  code        TEXT NOT NULL,
  name        TEXT NOT NULL,
  active      INTEGER NOT NULL DEFAULT 1,
  sort_order  INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL
);
CREATE UNIQUE INDEX uq_cost_codes_code ON cost_codes(code COLLATE NOCASE);

-- Generic starter list (standard construction divisions). Edit in Administration → Settings → Time cards.
INSERT INTO cost_codes (id, code, name, sort_order, created_at) VALUES
  ('cc_01100', '01-100', 'General conditions', 1, datetime('now')),
  ('cc_02200', '02-200', 'Sitework', 2, datetime('now')),
  ('cc_03300', '03-300', 'Concrete', 3, datetime('now')),
  ('cc_04200', '04-200', 'Masonry', 4, datetime('now')),
  ('cc_05100', '05-100', 'Structural steel', 5, datetime('now')),
  ('cc_06100', '06-100', 'Rough carpentry', 6, datetime('now')),
  ('cc_06200', '06-200', 'Finish carpentry', 7, datetime('now')),
  ('cc_07200', '07-200', 'Insulation', 8, datetime('now')),
  ('cc_08100', '08-100', 'Doors and frames', 9, datetime('now')),
  ('cc_09200', '09-200', 'Drywall', 10, datetime('now')),
  ('cc_09900', '09-900', 'Painting', 11, datetime('now')),
  ('cc_31000', '31-000', 'Earthwork', 12, datetime('now')),
  ('cc_shop',  'SHOP',   'Shop / yard', 13, datetime('now')),
  ('cc_travel','TRAVEL', 'Travel between sites', 14, datetime('now'));

-- New permission for existing installations (new installations get it from the role defaults).
INSERT OR IGNORE INTO role_permissions (role_id, permission)
  SELECT id, 'timesheets.crew' FROM roles WHERE key IN ('owner','executive','administrator','project_manager','superintendent','foreman');
