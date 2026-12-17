-- Phase 4: drone mapping datasets, 3D models and 3D annotations.
--
-- Photogrammetry is NOT done in Cloudflare Workers. A dataset stores the outputs of
-- external processing software (textured mesh, orthophoto, point cloud, report) and/or
-- the raw flight photos so they can be sent to a processor. See docs/DRONE_PROCESSING.md.
--
-- 3D coordinates are in the model's own local frame (glTF convention: metres, Y up).
-- Optional georeferencing maps that frame to the real world (origin lat/lon/alt + rotation).

CREATE TABLE drone_datasets (
  id            TEXT PRIMARY KEY,
  project_id    TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name          TEXT NOT NULL,
  captured_on   TEXT,                         -- flight date
  pilot_id      TEXT REFERENCES users(id),
  aircraft      TEXT,
  description   TEXT,
  status        TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','awaiting_processing','processing','ready','failed')),
  published     INTEGER NOT NULL DEFAULT 0,   -- visible to everyone with drone.view on the project
  published_by  TEXT REFERENCES users(id),
  published_at  TEXT,
  georef        TEXT,                         -- JSON {lat, lon, alt, headingDeg, units}
  thumb_file_id TEXT REFERENCES files(id),
  created_by    TEXT REFERENCES users(id),
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL,
  deleted_at    TEXT
);
CREATE INDEX idx_drone_datasets_project ON drone_datasets(project_id, captured_on);

-- Files that make up a dataset.
CREATE TABLE drone_assets (
  id          TEXT PRIMARY KEY,
  dataset_id  TEXT NOT NULL REFERENCES drone_datasets(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL CHECK (kind IN ('model','orthophoto','pointcloud','elevation','raw_image','report','other')),
  file_id     TEXT NOT NULL REFERENCES files(id),
  metadata    TEXT,                           -- JSON (e.g. orthophoto bounds in model units)
  created_by  TEXT REFERENCES users(id),
  created_at  TEXT NOT NULL
);
CREATE INDEX idx_drone_assets_dataset ON drone_assets(dataset_id, kind);

-- 3D annotations: pins, issues, labels and (Phase 5) measurements.
CREATE TABLE annotations_3d (
  id           TEXT PRIMARY KEY,
  project_id   TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  dataset_id   TEXT NOT NULL REFERENCES drone_datasets(id) ON DELETE CASCADE,
  type         TEXT NOT NULL,                 -- pin | issue | label | distance | area | volume | elevation | polyline
  geometry     TEXT NOT NULL,                 -- JSON {points: [[x,y,z], ...], normal?: [x,y,z]}
  camera       TEXT,                          -- JSON saved view {position:[x,y,z], target:[x,y,z]}
  title        TEXT,
  text         TEXT,
  color        TEXT NOT NULL DEFAULT '#c0392b',
  result       TEXT,                          -- JSON computed measurement (Phase 5)
  visibility   TEXT NOT NULL DEFAULT 'shared' CHECK (visibility IN ('private','shared')),
  status       TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved')),
  assignee_id  TEXT REFERENCES users(id),
  due_date     TEXT,
  version      INTEGER NOT NULL DEFAULT 1,
  created_by   TEXT NOT NULL REFERENCES users(id),
  created_at   TEXT NOT NULL,
  updated_by   TEXT REFERENCES users(id),
  updated_at   TEXT NOT NULL,
  deleted_at   TEXT
);
CREATE INDEX idx_ann3d_dataset ON annotations_3d(dataset_id, deleted_at);

CREATE TABLE annotation_3d_comments (
  id             TEXT PRIMARY KEY,
  annotation_id  TEXT NOT NULL REFERENCES annotations_3d(id) ON DELETE CASCADE,
  body           TEXT NOT NULL,
  file_id        TEXT REFERENCES files(id),
  created_by     TEXT NOT NULL REFERENCES users(id),
  created_at     TEXT NOT NULL,
  deleted_at     TEXT
);
CREATE INDEX idx_ann3d_comments ON annotation_3d_comments(annotation_id, created_at);
