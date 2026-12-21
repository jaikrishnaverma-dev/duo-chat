ALTER TABLE rooms
  ADD COLUMN room_type ENUM('direct', 'group', 'flexible') NOT NULL DEFAULT 'flexible' AFTER name;

-- Classify existing rooms safely: rooms with capacity > 2 or > 2 members are clearly groups
UPDATE rooms r
SET r.room_type = 'group'
WHERE r.max_members > 2
   OR (SELECT COUNT(*) FROM members m WHERE m.room_id = r.id) > 2;

CREATE TABLE IF NOT EXISTS room_invites (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  room_id BIGINT UNSIGNED NOT NULL,
  invited_email VARCHAR(255) NOT NULL,
  invited_by_email VARCHAR(255) NULL DEFAULT NULL,
  invite_token VARCHAR(64) NOT NULL,
  accepted_at DATETIME(3) NULL DEFAULT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uniq_room_invite_token (invite_token),
  UNIQUE KEY uniq_room_invite_email (room_id, invited_email),
  KEY idx_room_invites_email (invited_email),
  CONSTRAINT fk_room_invites_room
    FOREIGN KEY (room_id) REFERENCES rooms (id)
    ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS member_preferences (
  room_id BIGINT UNSIGNED NOT NULL,
  member_id BIGINT UNSIGNED NOT NULL,
  owner_email VARCHAR(255) NULL DEFAULT NULL,
  lock_mode ENUM('auto', 'always', 'never') NOT NULL DEFAULT 'auto',
  is_pinned TINYINT(1) NOT NULL DEFAULT 0,
  is_muted TINYINT(1) NOT NULL DEFAULT 0,
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (room_id, member_id),
  KEY idx_member_prefs_email (owner_email),
  CONSTRAINT fk_member_prefs_room
    FOREIGN KEY (room_id) REFERENCES rooms (id)
    ON DELETE CASCADE,
  CONSTRAINT fk_member_prefs_member
    FOREIGN KEY (member_id) REFERENCES members (id)
    ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
