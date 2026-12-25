ALTER TABLE users ADD COLUMN is_admin INTEGER NOT NULL DEFAULT 0 CHECK (is_admin IN (0, 1));

DELETE FROM login_sessions WHERE realm <> 'user';

DROP TABLE admin_principals;
