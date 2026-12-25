CREATE TABLE events (
  id INTEGER PRIMARY KEY,
  session_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  ts INTEGER NOT NULL,
  run_id TEXT,
  stream TEXT NOT NULL CHECK (stream IN ('out', 'err', 'hub')),
  off_from INTEGER,
  off_to INTEGER,
  kind TEXT NOT NULL,
  subtype TEXT,
  lane TEXT NOT NULL DEFAULT 'main' CHECK (lane IN ('main', 'sub')),
  visible INTEGER NOT NULL CHECK (visible IN (0, 1)),
  op_id TEXT,
  payload TEXT NOT NULL
) STRICT;

CREATE UNIQUE INDEX events_seq ON events(session_id, seq);
CREATE INDEX events_visible ON events(session_id, visible, seq);
CREATE UNIQUE INDEX events_op ON events(session_id, op_id) WHERE op_id IS NOT NULL;
