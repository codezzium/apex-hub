CREATE TABLE account_probes (
  account_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  attempted_at INTEGER NOT NULL,
  failed_at INTEGER,
  error TEXT,
  grant_id TEXT REFERENCES grants(id) ON DELETE SET NULL
) STRICT;
