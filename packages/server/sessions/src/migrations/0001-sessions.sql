CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  grant_id TEXT NOT NULL REFERENCES grants(id),
  cwd TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  claude_session_id TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  archived_at INTEGER,
  read_only INTEGER NOT NULL DEFAULT 0 CHECK (read_only IN (0, 1))
) STRICT;

CREATE INDEX sessions_user ON sessions(user_id, updated_at);
