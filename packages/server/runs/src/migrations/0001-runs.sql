CREATE TABLE runs (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  grant_id TEXT NOT NULL REFERENCES grants(id),
  claude_session_id TEXT NOT NULL,
  cwd TEXT NOT NULL,
  account_id TEXT,
  state TEXT NOT NULL CHECK (state IN ('starting', 'live', 'exited', 'lost')),
  out_offset INTEGER NOT NULL DEFAULT 0,
  err_offset INTEGER NOT NULL DEFAULT 0,
  exit_code INTEGER,
  reason TEXT,
  started_at INTEGER NOT NULL,
  ended_at INTEGER
) STRICT;

CREATE INDEX runs_session ON runs(session_id, started_at);
CREATE INDEX runs_open ON runs(state) WHERE state IN ('starting', 'live');

CREATE TABLE outbox (
  uuid TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  run_id TEXT REFERENCES runs(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  sent_at INTEGER,
  acked_at INTEGER
) STRICT;

CREATE INDEX outbox_pending ON outbox(session_id, created_at) WHERE acked_at IS NULL;
