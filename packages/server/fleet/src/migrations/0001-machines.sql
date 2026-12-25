CREATE TABLE machines (
  id TEXT PRIMARY KEY,
  space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'host' CHECK (kind IN ('host', 'container')),
  parent_id TEXT REFERENCES machines(id),
  ssh_alias TEXT NOT NULL UNIQUE,
  host_name TEXT,
  transport TEXT NOT NULL DEFAULT 'ssh2' CHECK (transport IN ('ssh2', 'openssh')),
  is_hub_host INTEGER NOT NULL DEFAULT 0 CHECK (is_hub_host IN (0, 1)),
  created_at INTEGER NOT NULL,
  removed_at INTEGER,
  removed_name TEXT
) STRICT;

CREATE UNIQUE INDEX machines_space_name ON machines(space_id, name);
CREATE INDEX machines_space ON machines(space_id, removed_at);

CREATE TABLE host_keys (
  machine_id TEXT NOT NULL REFERENCES machines(id) ON DELETE CASCADE,
  hop TEXT NOT NULL,
  key_type TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  key TEXT NOT NULL,
  pinned_at INTEGER NOT NULL,
  PRIMARY KEY (machine_id, hop, fingerprint)
) STRICT;

CREATE TABLE grants (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  machine_id TEXT NOT NULL REFERENCES machines(id) ON DELETE CASCADE,
  os_user TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'direct' CHECK (kind IN ('direct', 'container')),
  claude_version TEXT,
  checked_at INTEGER,
  created_at INTEGER NOT NULL,
  removed_at INTEGER
) STRICT;

CREATE INDEX grants_user ON grants(user_id);
CREATE INDEX grants_machine ON grants(machine_id);
