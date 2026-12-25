ALTER TABLE claude_defaults ADD COLUMN ultracode_available INTEGER CHECK (ultracode_available IN (0, 1));
