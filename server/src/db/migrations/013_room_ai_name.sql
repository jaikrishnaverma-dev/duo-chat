ALTER TABLE rooms
  ADD COLUMN ai_name VARCHAR(40) NOT NULL DEFAULT 'Duo AI' AFTER password_enabled;
