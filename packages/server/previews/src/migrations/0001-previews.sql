CREATE TABLE preview_labels (
  label TEXT PRIMARY KEY,
  grant_id TEXT NOT NULL UNIQUE,
  hub TEXT
) STRICT;

CREATE TABLE preview_ports (
  grant_id TEXT NOT NULL,
  port INTEGER NOT NULL,
  opened_at INTEGER NOT NULL,
  PRIMARY KEY (grant_id, port)
) STRICT;

CREATE TABLE preview_shares (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  grant_id TEXT NOT NULL,
  port INTEGER NOT NULL,
  path TEXT NOT NULL,
  scope TEXT NOT NULL CHECK (scope IN ('page', 'pattern', 'site')),
  rules TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  until_at INTEGER
) STRICT;

CREATE INDEX preview_shares_place ON preview_shares(grant_id, port);
CREATE INDEX preview_shares_session ON preview_shares(session_id);
