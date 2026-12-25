ALTER TABLE session_state ADD COLUMN file_mode TEXT CHECK (file_mode IN ('folder', 'message'));
