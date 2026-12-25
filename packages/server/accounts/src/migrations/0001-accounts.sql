CREATE TABLE accounts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  email TEXT,
  plan TEXT,
  position INTEGER NOT NULL,
  limited_until INTEGER,
  limited_window TEXT,
  created_at INTEGER NOT NULL
) STRICT;

CREATE INDEX accounts_user ON accounts(user_id, position);

CREATE TABLE account_slots (
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  grant_id TEXT NOT NULL REFERENCES grants(id) ON DELETE CASCADE,
  state TEXT NOT NULL CHECK (state IN ('written', 'missing', 'failed')),
  written_at INTEGER,
  checked_at INTEGER NOT NULL,
  PRIMARY KEY (account_id, grant_id)
) STRICT;

CREATE TABLE account_usage (
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  window TEXT NOT NULL,
  utilization REAL,
  resets_at INTEGER,
  status TEXT NOT NULL,
  observed_at INTEGER NOT NULL,
  PRIMARY KEY (account_id, window)
) STRICT;
