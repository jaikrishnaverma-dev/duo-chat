ALTER TABLE rooms
  ADD COLUMN max_members INT UNSIGNED NOT NULL DEFAULT 2,
  ADD COLUMN creator_member_id BIGINT UNSIGNED NULL DEFAULT NULL;

UPDATE rooms r
SET creator_member_id = (
  SELECT MIN(m.id)
  FROM members m
  WHERE m.room_id = r.id
)
WHERE creator_member_id IS NULL;
