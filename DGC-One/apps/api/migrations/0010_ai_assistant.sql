-- Phase 8 (part): AI assistant usage log. Only metadata is kept, never the questions or answers.
CREATE TABLE ai_requests (
  id               TEXT PRIMARY KEY,
  user_id          TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id       TEXT REFERENCES projects(id) ON DELETE SET NULL,
  provider         TEXT NOT NULL,
  model            TEXT NOT NULL,
  included_project INTEGER NOT NULL DEFAULT 0,  -- 1 when project information was sent with the question
  chars_sent       INTEGER NOT NULL DEFAULT 0,
  chars_received   INTEGER NOT NULL DEFAULT 0,
  status           TEXT NOT NULL CHECK (status IN ('ok','error','refused')),
  error            TEXT,
  created_at       TEXT NOT NULL
);
CREATE INDEX idx_ai_requests_user ON ai_requests(user_id, created_at);
CREATE INDEX idx_ai_requests_created ON ai_requests(created_at);
