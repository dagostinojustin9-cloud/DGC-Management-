-- Phase 3: construction drawings, revisions, markups and collaboration.
--
-- Coordinates: every markup geometry is stored in PDF page space at scale 1
-- (points, origin top-left, y down, after the page's own /Rotate is applied),
-- i.e. the same space PDF.js uses for a viewport with scale = 1. The page size
-- in that space is stored on the revision (page_width / page_height), so
-- markups stay attached to the same spot at any zoom level, on any device.

-- A drawing set is an issue/package, e.g. "Issued for Construction 2026-03-01".
CREATE TABLE drawing_sets (
  id           TEXT PRIMARY KEY,
  project_id   TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name         TEXT NOT NULL,
  issued_on    TEXT,
  description  TEXT,
  created_by   TEXT REFERENCES users(id),
  created_at   TEXT NOT NULL
);
CREATE INDEX idx_drawing_sets_project ON drawing_sets(project_id);

-- A sheet is one drawing (e.g. A-101 First Floor Plan) that persists across revisions.
CREATE TABLE drawing_sheets (
  id                   TEXT PRIMARY KEY,
  project_id           TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  set_id               TEXT REFERENCES drawing_sets(id) ON DELETE SET NULL,
  number               TEXT NOT NULL,                -- A-101
  title                TEXT NOT NULL,
  discipline           TEXT NOT NULL DEFAULT 'general',
  current_revision_id  TEXT,                         -- approved revision shown by default
  sort_order           INTEGER NOT NULL DEFAULT 0,
  created_by           TEXT REFERENCES users(id),
  created_at           TEXT NOT NULL,
  updated_at           TEXT NOT NULL,
  deleted_at           TEXT
);
CREATE UNIQUE INDEX idx_sheets_number ON drawing_sheets(project_id, number) WHERE deleted_at IS NULL;

-- One row per uploaded revision of a sheet. Several sheets may share one
-- multi-page PDF (file_id + page_index). Files are never overwritten.
CREATE TABLE drawing_revisions (
  id             TEXT PRIMARY KEY,
  sheet_id       TEXT NOT NULL REFERENCES drawing_sheets(id) ON DELETE CASCADE,
  project_id     TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  revision       TEXT NOT NULL,                      -- "0", "1", "A", "B"
  revision_date  TEXT,
  description    TEXT,
  file_id        TEXT NOT NULL REFERENCES files(id),
  page_index     INTEGER NOT NULL DEFAULT 0,         -- 0-based page in file
  page_width     REAL NOT NULL,                      -- PDF points (scale 1, rotation applied)
  page_height    REAL NOT NULL,
  thumb_file_id  TEXT REFERENCES files(id),
  status         TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','current','superseded','rejected')),
  -- Scale calibration: real-world units per PDF point, set by "calibrate" or a known scale.
  scale_units_per_point REAL,
  scale_unit     TEXT,                               -- ft | in | m | mm
  scale_label    TEXT,                               -- e.g. 1/8" = 1'-0"
  uploaded_by    TEXT REFERENCES users(id),
  created_at     TEXT NOT NULL,
  decided_by     TEXT REFERENCES users(id),
  decided_at     TEXT,
  decision_note  TEXT
);
CREATE INDEX idx_revisions_sheet ON drawing_revisions(sheet_id, created_at);
CREATE INDEX idx_revisions_project_status ON drawing_revisions(project_id, status);

-- Markups and comments on a specific revision.
-- visibility: private (author only) | shared (project) ; status: open | resolved (issues),
-- approved_* marks an official markup (drawings.approve_markups).
CREATE TABLE markups (
  id             TEXT PRIMARY KEY,
  project_id     TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  sheet_id       TEXT NOT NULL REFERENCES drawing_sheets(id) ON DELETE CASCADE,
  revision_id    TEXT NOT NULL REFERENCES drawing_revisions(id) ON DELETE CASCADE,
  type           TEXT NOT NULL,
  geometry       TEXT NOT NULL,                      -- JSON, page space
  style          TEXT NOT NULL DEFAULT '{}',         -- JSON {color, width, fill, opacity, fontSize}
  text           TEXT,
  visibility     TEXT NOT NULL DEFAULT 'shared' CHECK (visibility IN ('private','shared')),
  status         TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved')),
  assignee_id    TEXT REFERENCES users(id),
  due_date       TEXT,
  link_sheet_id  TEXT REFERENCES drawing_sheets(id) ON DELETE SET NULL,
  approved_by    TEXT REFERENCES users(id),
  approved_at    TEXT,
  carried_from   TEXT,                               -- markup id this was copied from (revision carry-forward)
  version        INTEGER NOT NULL DEFAULT 1,         -- optimistic concurrency
  created_by     TEXT NOT NULL REFERENCES users(id),
  created_at     TEXT NOT NULL,
  updated_by     TEXT REFERENCES users(id),
  updated_at     TEXT NOT NULL,
  deleted_at     TEXT
);
CREATE INDEX idx_markups_revision ON markups(revision_id, deleted_at);
CREATE INDEX idx_markups_project_issue ON markups(project_id, type, status);

CREATE TABLE markup_comments (
  id          TEXT PRIMARY KEY,
  markup_id   TEXT NOT NULL REFERENCES markups(id) ON DELETE CASCADE,
  body        TEXT NOT NULL,
  file_id     TEXT REFERENCES files(id),             -- optional photo/attachment
  created_by  TEXT NOT NULL REFERENCES users(id),
  created_at  TEXT NOT NULL,
  edited_at   TEXT,
  deleted_at  TEXT
);
CREATE INDEX idx_markup_comments ON markup_comments(markup_id, created_at);

-- Per-user "last seen" so the sheet list can flag new revisions and comments.
CREATE TABLE sheet_views (
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  sheet_id    TEXT NOT NULL REFERENCES drawing_sheets(id) ON DELETE CASCADE,
  viewed_at   TEXT NOT NULL,
  PRIMARY KEY (user_id, sheet_id)
);
