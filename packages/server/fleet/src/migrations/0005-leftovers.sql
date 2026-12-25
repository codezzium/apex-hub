ALTER TABLE machines ADD COLUMN leftover INTEGER NOT NULL DEFAULT 0 CHECK (leftover IN (0, 1));

CREATE INDEX machines_leftover ON machines(parent_id) WHERE leftover = 1;
