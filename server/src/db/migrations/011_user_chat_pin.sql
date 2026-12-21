CREATE TABLE IF NOT EXISTS user_lock_pins (
  id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  owner_email VARCHAR(191) NOT NULL,
  spent_user_id BIGINT UNSIGNED NULL,
  pin_hash VARCHAR(255) NOT NULL,
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uniq_user_lock_pin_email (owner_email)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Remove all existing chat/group locks across the server; locking is now strictly user-based via personal PIN.
UPDATE member_preferences SET lock_mode = 'never';
ALTER TABLE member_preferences
  MODIFY COLUMN lock_mode ENUM('auto', 'always', 'never') NOT NULL DEFAULT 'never';
UPDATE rooms SET password_enabled = 0;
