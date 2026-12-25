CREATE TABLE session_state (
  session_id TEXT PRIMARY KEY,
  status TEXT NOT NULL CHECK (status IN ('starting', 'ready', 'busy', 'waiting_answer', 'limited', 'stopped', 'failed', 'offline')),
  looping INTEGER NOT NULL DEFAULT 0 CHECK (looping IN (0, 1)),
  background INTEGER NOT NULL DEFAULT 0 CHECK (background IN (0, 1)),
  model TEXT,
  permission_mode TEXT NOT NULL DEFAULT 'default',
  effort TEXT,
  account_mode TEXT NOT NULL DEFAULT 'auto',
  active_account_id TEXT,
  head_seq INTEGER NOT NULL DEFAULT 0,
  pending TEXT NOT NULL DEFAULT '[]',
  last_activity_at INTEGER NOT NULL
) STRICT;
