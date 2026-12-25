ALTER TABLE machines ADD COLUMN host_grant_id TEXT REFERENCES grants(id);
ALTER TABLE machines ADD COLUMN container_name TEXT;
ALTER TABLE machines ADD COLUMN disk_gb INTEGER;
ALTER TABLE machines ADD COLUMN state TEXT NOT NULL DEFAULT 'ready' CHECK (state IN ('creating', 'ready', 'failed'));
ALTER TABLE machines ADD COLUMN state_note TEXT;

CREATE INDEX machines_parent ON machines(parent_id) WHERE parent_id IS NOT NULL;

ALTER TABLE grants ADD COLUMN incus TEXT;

CREATE TABLE machine_facts (
  machine_id TEXT PRIMARY KEY REFERENCES machines(id) ON DELETE CASCADE,
  checked_at INTEGER NOT NULL,
  cpus INTEGER,
  mem_total INTEGER,
  mem_free INTEGER,
  disk_total INTEGER,
  disk_free INTEGER,
  pool_total INTEGER,
  pool_free INTEGER
) STRICT;
