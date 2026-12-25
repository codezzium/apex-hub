CREATE TABLE claude_commands (
  grant_id TEXT NOT NULL REFERENCES grants(id) ON DELETE CASCADE,
  cwd TEXT NOT NULL,
  commands TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (grant_id, cwd)
) STRICT;
