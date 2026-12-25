ALTER TABLE session_state ADD COLUMN ultracode INTEGER NOT NULL DEFAULT 0 CHECK (ultracode IN (0, 1));
ALTER TABLE session_state ADD COLUMN ultracode_available INTEGER CHECK (ultracode_available IN (0, 1));
