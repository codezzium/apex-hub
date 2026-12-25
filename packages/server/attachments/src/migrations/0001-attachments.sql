CREATE TABLE attachments (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  media_type TEXT NOT NULL,
  image INTEGER NOT NULL CHECK (image IN (0, 1)),
  size INTEGER NOT NULL CHECK (size >= 0),
  place TEXT CHECK (place IN ('inline', 'folder')),
  path TEXT,
  op_id TEXT,
  created_at INTEGER NOT NULL
) STRICT;

CREATE INDEX attachments_session ON attachments(session_id, op_id);
CREATE INDEX attachments_unsent ON attachments(user_id, created_at) WHERE op_id IS NULL;

CREATE TABLE attachment_folders (
  session_id TEXT PRIMARY KEY,
  grant_id TEXT NOT NULL,
  cwd TEXT NOT NULL,
  dropped_at INTEGER
) STRICT;

CREATE INDEX attachment_folders_dropped ON attachment_folders(dropped_at) WHERE dropped_at IS NOT NULL;
