ALTER TABLE grants ADD COLUMN power TEXT CHECK (power IN ('plain', 'strong'));

ALTER TABLE host_keys ADD COLUMN own INTEGER CHECK (own IN (0, 1));
