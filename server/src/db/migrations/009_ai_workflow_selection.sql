CREATE TABLE IF NOT EXISTS ai_user_settings (
  owner_email VARCHAR(255) NOT NULL,
  active_workflow_slug VARCHAR(120) NULL DEFAULT NULL,
  active_workflow_name VARCHAR(120) NULL DEFAULT NULL,
  active_workflow_url VARCHAR(512) NULL DEFAULT NULL,
  active_workflow_instructions TEXT NULL,
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (owner_email)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
