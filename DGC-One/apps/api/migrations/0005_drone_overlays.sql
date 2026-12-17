-- Phase 5: drawing overlays on drone maps.
--
-- A drawing sheet revision is draped over a drone dataset. The 2D similarity transform maps
-- PDF page points (top-left origin, as used by markups) to model ground coordinates (x, z):
--   x = a*px - b*py + tx
--   z = b*px + a*py + tz
-- It is usually solved from two control-point pairs picked by the user.
CREATE TABLE drone_overlays (
  id           TEXT PRIMARY KEY,
  project_id   TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  dataset_id   TEXT NOT NULL REFERENCES drone_datasets(id) ON DELETE CASCADE,
  revision_id  TEXT NOT NULL REFERENCES drawing_revisions(id),
  name         TEXT,
  transform    TEXT NOT NULL,                 -- JSON {a, b, tx, tz}
  crop         TEXT,                          -- JSON [x0, y0, x1, y1] page points (optional)
  opacity      REAL NOT NULL DEFAULT 0.75,
  created_by   TEXT NOT NULL REFERENCES users(id),
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL,
  deleted_at   TEXT
);
CREATE INDEX idx_drone_overlays_dataset ON drone_overlays(dataset_id, deleted_at);
