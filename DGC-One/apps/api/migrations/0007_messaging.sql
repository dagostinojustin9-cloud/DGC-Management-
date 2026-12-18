-- Messaging: project conversations, direct and group messages, with photo/file attachments.
--
-- kind = 'project'  → visible to everyone who can see the project (project access rules apply)
-- kind = 'direct'   → exactly two members; direct_key = "<userA>|<userB>" (sorted) keeps it unique
-- kind = 'group'    → named group of members
-- conversation_members also stores each person's read position (last_read_at) and
-- is filled in for project conversations the first time someone opens them.

CREATE TABLE conversations (
  id               TEXT PRIMARY KEY,
  kind             TEXT NOT NULL CHECK (kind IN ('project','direct','group')),
  project_id       TEXT REFERENCES projects(id) ON DELETE CASCADE,
  title            TEXT,
  direct_key       TEXT,
  is_default       INTEGER NOT NULL DEFAULT 0,     -- the project's main "General" conversation
  created_by       TEXT REFERENCES users(id),
  created_at       TEXT NOT NULL,
  last_message_at  TEXT,
  archived_at      TEXT,
  CHECK ((kind = 'project') = (project_id IS NOT NULL))
);
CREATE UNIQUE INDEX uq_conv_direct ON conversations(direct_key) WHERE direct_key IS NOT NULL;
CREATE UNIQUE INDEX uq_conv_project_default ON conversations(project_id) WHERE is_default = 1;
CREATE INDEX idx_conv_project ON conversations(project_id, last_message_at);

CREATE TABLE conversation_members (
  conversation_id  TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  user_id          TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  joined_at        TEXT NOT NULL,
  last_read_at     TEXT,
  muted            INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (conversation_id, user_id)
);
CREATE INDEX idx_conv_members_user ON conversation_members(user_id);

CREATE TABLE messages (
  id               TEXT PRIMARY KEY,
  conversation_id  TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  user_id          TEXT NOT NULL REFERENCES users(id),
  body             TEXT NOT NULL DEFAULT '',
  created_at       TEXT NOT NULL,
  edited_at        TEXT,
  deleted_at       TEXT
);
CREATE INDEX idx_messages_conv ON messages(conversation_id, created_at);

CREATE TABLE message_attachments (
  message_id  TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  file_id     TEXT NOT NULL REFERENCES files(id),
  sort_order  INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (message_id, file_id)
);
CREATE INDEX idx_message_attachments_file ON message_attachments(file_id);
