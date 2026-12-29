CREATE TABLE terminals (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  grant_id TEXT NOT NULL,
  cwd TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  used_at INTEGER NOT NULL,
  closed_at INTEGER
) STRICT;

CREATE INDEX terminals_grant ON terminals(grant_id);
