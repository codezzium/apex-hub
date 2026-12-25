ALTER TABLE machines ADD COLUMN charged_to TEXT REFERENCES users(id) ON DELETE SET NULL;

CREATE INDEX machines_charged ON machines(parent_id, charged_to) WHERE charged_to IS NOT NULL AND removed_at IS NULL;

CREATE TABLE pools (
  machine_id TEXT PRIMARY KEY REFERENCES machines(id) ON DELETE CASCADE,
  grant_id TEXT NOT NULL REFERENCES grants(id) ON DELETE CASCADE,
  open_to TEXT NOT NULL CHECK (open_to IN ('everyone', 'teams')),
  per_person INTEGER NOT NULL CHECK (per_person BETWEEN 1 AND 50),
  max_disk_gb INTEGER NOT NULL CHECK (max_disk_gb BETWEEN 5 AND 2000),
  updated_at INTEGER NOT NULL
) STRICT;

CREATE TABLE pool_teams (
  machine_id TEXT NOT NULL REFERENCES pools(machine_id) ON DELETE CASCADE,
  space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
  PRIMARY KEY (machine_id, space_id)
) STRICT;
