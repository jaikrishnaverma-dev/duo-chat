ALTER TABLE members
  ADD COLUMN spent_user_id BIGINT UNSIGNED NULL DEFAULT NULL AFTER name,
  ADD COLUMN email VARCHAR(255) NULL DEFAULT NULL AFTER spent_user_id,
  ADD UNIQUE KEY uniq_members_room_email (room_id, email),
  ADD KEY idx_members_email (email),
  ADD KEY idx_members_spent_user (spent_user_id);
