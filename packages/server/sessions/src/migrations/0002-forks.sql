CREATE TABLE session_copies (
  session_id TEXT PRIMARY KEY,
  sources TEXT NOT NULL,
  points TEXT NOT NULL,
  finished INTEGER NOT NULL DEFAULT 0 CHECK (finished IN (0, 1))
) STRICT;
