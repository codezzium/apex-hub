CREATE TABLE host_upkeep (
  machine_id TEXT PRIMARY KEY REFERENCES machines(id) ON DELETE CASCADE,
  checked_at INTEGER NOT NULL,
  facts TEXT NOT NULL
) STRICT;
