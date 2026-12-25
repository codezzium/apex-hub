CREATE TABLE account_leftovers (
  account_id TEXT NOT NULL,
  grant_id TEXT NOT NULL REFERENCES grants(id) ON DELETE CASCADE,
  since INTEGER NOT NULL,
  PRIMARY KEY (account_id, grant_id)
) STRICT;
