CREATE TABLE run_leftovers (
  grant_id TEXT PRIMARY KEY REFERENCES grants(id) ON DELETE CASCADE,
  wanted_at INTEGER NOT NULL
) STRICT;

INSERT INTO run_leftovers (grant_id, wanted_at)
SELECT DISTINCT grant_id, unixepoch() * 1000 FROM runs WHERE out_offset > 0 OR err_offset > 0;
