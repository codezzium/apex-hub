CREATE TABLE spaces (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('personal', 'team')),
  name TEXT NOT NULL,
  owner_id TEXT REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  deleted_at INTEGER,
  CHECK ((kind = 'personal') = (owner_id IS NOT NULL))
) STRICT;

CREATE UNIQUE INDEX spaces_personal ON spaces(owner_id) WHERE kind = 'personal';

CREATE TABLE space_members (
  space_id TEXT NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('owner', 'admin', 'member')),
  status TEXT NOT NULL CHECK (status IN ('invited', 'active')),
  invited_by TEXT,
  created_at INTEGER NOT NULL,
  joined_at INTEGER,
  PRIMARY KEY (space_id, user_id)
) STRICT;

CREATE INDEX space_members_user ON space_members(user_id);
