-- Phase 2: file storage, document library, employee records

-- Every stored object in R2 has one row here. Originals are never overwritten:
-- a new revision is always a new file row and a new R2 key.
CREATE TABLE files (
  id              TEXT PRIMARY KEY,
  storage_key     TEXT NOT NULL UNIQUE,          -- R2 object key (private bucket)
  project_id      TEXT REFERENCES projects(id) ON DELETE SET NULL,
  purpose         TEXT NOT NULL,                 -- document | drawing | media | drone | avatar | attachment | cover | certification | ticket
  original_name   TEXT NOT NULL,
  content_type    TEXT NOT NULL,
  extension       TEXT NOT NULL,
  size_bytes      INTEGER NOT NULL DEFAULT 0,
  sha256          TEXT,
  status          TEXT NOT NULL DEFAULT 'uploading' CHECK (status IN ('uploading','ready','failed','quarantined')),
  scan_status     TEXT NOT NULL DEFAULT 'not_scanned' CHECK (scan_status IN ('not_scanned','pending','clean','infected','error')),
  multipart_upload_id TEXT,
  part_size       INTEGER,
  preview_key     TEXT,                          -- optimized preview / thumbnail (derived, never replaces original)
  thumb_key       TEXT,
  width           INTEGER,
  height          INTEGER,
  metadata        TEXT,                          -- JSON
  uploaded_by     TEXT REFERENCES users(id),
  created_at      TEXT NOT NULL,
  completed_at    TEXT
);
CREATE INDEX idx_files_project ON files(project_id, purpose);
CREATE INDEX idx_files_uploader ON files(uploaded_by, status);

CREATE TABLE upload_parts (
  file_id      TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  part_number  INTEGER NOT NULL,
  etag         TEXT NOT NULL,
  size_bytes   INTEGER NOT NULL,
  PRIMARY KEY (file_id, part_number)
);

-- Document library --------------------------------------------------------

CREATE TABLE document_folders (
  id          TEXT PRIMARY KEY,
  project_id  TEXT REFERENCES projects(id) ON DELETE CASCADE,   -- NULL = company library
  parent_id   TEXT REFERENCES document_folders(id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  created_by  TEXT REFERENCES users(id),
  created_at  TEXT NOT NULL
);
CREATE INDEX idx_doc_folders_project ON document_folders(project_id, parent_id);

CREATE TABLE documents (
  id                 TEXT PRIMARY KEY,
  project_id         TEXT REFERENCES projects(id) ON DELETE CASCADE,  -- NULL = company library
  folder_id          TEXT REFERENCES document_folders(id) ON DELETE SET NULL,
  title              TEXT NOT NULL,
  description        TEXT,
  category           TEXT NOT NULL DEFAULT 'general',
  visibility         TEXT NOT NULL DEFAULT 'project' CHECK (visibility IN ('project','managers','accounting','hr')),
  status             TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','pending_approval','approved','rejected')),
  current_version_id TEXT,
  expires_on         TEXT,
  reference_type     TEXT,          -- optional link: subcontractor | equipment | user
  reference_id       TEXT,
  created_by         TEXT REFERENCES users(id),
  created_at         TEXT NOT NULL,
  updated_at         TEXT NOT NULL,
  deleted_at         TEXT
);
CREATE INDEX idx_documents_project ON documents(project_id, folder_id);
CREATE INDEX idx_documents_expiry ON documents(expires_on);
CREATE INDEX idx_documents_ref ON documents(reference_type, reference_id);

CREATE TABLE document_versions (
  id              TEXT PRIMARY KEY,
  document_id     TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  version_number  INTEGER NOT NULL,
  file_id         TEXT NOT NULL REFERENCES files(id),
  notes           TEXT,
  uploaded_by     TEXT REFERENCES users(id),
  created_at      TEXT NOT NULL,
  UNIQUE (document_id, version_number)
);

CREATE TABLE document_approvals (
  id            TEXT PRIMARY KEY,
  document_id   TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  version_id    TEXT NOT NULL REFERENCES document_versions(id) ON DELETE CASCADE,
  requested_by  TEXT REFERENCES users(id),
  requested_at  TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  decided_by    TEXT REFERENCES users(id),
  decided_at    TEXT,
  comment       TEXT
);
CREATE INDEX idx_doc_approvals_status ON document_approvals(status);

-- Every download is recorded (who, what, when) for the audit trail.
CREATE TABLE file_access_log (
  id          TEXT PRIMARY KEY,
  file_id     TEXT NOT NULL,
  user_id     TEXT,
  action      TEXT NOT NULL,     -- download | view | signed_url
  ip          TEXT,
  created_at  TEXT NOT NULL
);
CREATE INDEX idx_file_access_file ON file_access_log(file_id, created_at);

-- Employees ---------------------------------------------------------------

CREATE TABLE certifications (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name         TEXT NOT NULL,          -- e.g. OSHA 30, CDL Class A, First Aid/CPR
  issuer       TEXT,
  number       TEXT,
  issued_on    TEXT,
  expires_on   TEXT,
  file_id      TEXT REFERENCES files(id),
  created_by   TEXT REFERENCES users(id),
  created_at   TEXT NOT NULL
);
CREATE INDEX idx_certs_user ON certifications(user_id);
CREATE INDEX idx_certs_expiry ON certifications(expires_on);

CREATE TABLE training_records (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  course        TEXT NOT NULL,
  provider      TEXT,
  completed_on  TEXT NOT NULL,
  hours         REAL,
  notes         TEXT,
  file_id       TEXT REFERENCES files(id),
  created_by    TEXT REFERENCES users(id),
  created_at    TEXT NOT NULL
);
CREATE INDEX idx_training_user ON training_records(user_id);

-- Reminder bookkeeping so the daily job does not send duplicates.
CREATE TABLE reminders_sent (
  key         TEXT PRIMARY KEY,    -- e.g. cert:<id>:30
  created_at  TEXT NOT NULL
);
