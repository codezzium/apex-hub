CREATE TABLE claude_defaults (
  grant_id TEXT NOT NULL REFERENCES grants(id) ON DELETE CASCADE,
  account_key TEXT NOT NULL,
  models TEXT,
  model TEXT,
  effort TEXT,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (grant_id, account_key)
) STRICT;
