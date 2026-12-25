CREATE TABLE admin_log (
  id TEXT PRIMARY KEY,
  ts INTEGER NOT NULL,
  admin_id TEXT NOT NULL,
  action TEXT NOT NULL,
  target_kind TEXT NOT NULL,
  target_id TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '{}'
) STRICT;

CREATE INDEX admin_log_ts ON admin_log(ts);
