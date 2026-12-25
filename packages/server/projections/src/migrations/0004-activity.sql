CREATE TABLE session_state_next (
  session_id TEXT PRIMARY KEY,
  status TEXT NOT NULL CHECK (status IN ('starting', 'ready', 'busy', 'background', 'waiting_answer', 'limited', 'stopped', 'failed', 'offline')),
  looping INTEGER NOT NULL DEFAULT 0 CHECK (looping IN (0, 1)),
  background INTEGER NOT NULL DEFAULT 0 CHECK (background IN (0, 1)),
  model TEXT,
  permission_mode TEXT NOT NULL DEFAULT 'default',
  effort TEXT,
  account_mode TEXT NOT NULL DEFAULT 'auto',
  active_account_id TEXT,
  head_seq INTEGER NOT NULL DEFAULT 0,
  pending TEXT NOT NULL DEFAULT '[]',
  last_activity_at INTEGER NOT NULL,
  applied_model TEXT,
  applied_effort TEXT,
  ultracode INTEGER NOT NULL DEFAULT 0 CHECK (ultracode IN (0, 1)),
  ultracode_available INTEGER CHECK (ultracode_available IN (0, 1)),
  activity TEXT NOT NULL DEFAULT '',
  context TEXT
) STRICT;

INSERT INTO session_state_next (
  session_id, status, looping, background, model, permission_mode, effort, account_mode,
  active_account_id, head_seq, pending, last_activity_at, applied_model, applied_effort,
  ultracode, ultracode_available
)
SELECT
  session_id, status, looping, 0, model, permission_mode, effort, account_mode,
  active_account_id, head_seq, pending, last_activity_at, applied_model, applied_effort,
  ultracode, ultracode_available
FROM session_state;

DROP TABLE session_state;

ALTER TABLE session_state_next RENAME TO session_state;
