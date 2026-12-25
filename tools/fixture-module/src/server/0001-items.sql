CREATE TABLE fixture_items (
  id TEXT PRIMARY KEY,
  body TEXT NOT NULL
) STRICT;

CREATE INDEX fixture_items_body ON fixture_items(body);
