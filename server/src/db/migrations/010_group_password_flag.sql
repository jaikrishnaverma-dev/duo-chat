ALTER TABLE rooms
  ADD COLUMN password_enabled TINYINT(1) NOT NULL DEFAULT 1 AFTER password_hash;
