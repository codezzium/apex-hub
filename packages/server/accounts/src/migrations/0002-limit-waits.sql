CREATE TABLE limit_waits (
  session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
  wake_at INTEGER NOT NULL,
  prompt_uuid TEXT NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;
