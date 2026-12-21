CREATE TABLE IF NOT EXISTS ai_messages (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  owner_email VARCHAR(255) NOT NULL,
  role ENUM('user', 'assistant') NOT NULL,
  content MEDIUMTEXT NOT NULL,
  model VARCHAR(120) NULL DEFAULT NULL,
  tool_events JSON NULL DEFAULT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY idx_ai_messages_owner (owner_email, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS ai_mcp_servers (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  owner_email VARCHAR(255) NOT NULL,
  name VARCHAR(80) NOT NULL,
  server_url VARCHAR(512) NOT NULL,
  auth_token VARCHAR(512) NULL DEFAULT NULL,
  description VARCHAR(255) NULL DEFAULT NULL,
  enabled TINYINT(1) NOT NULL DEFAULT 1,
  is_default TINYINT(1) NOT NULL DEFAULT 0,
  disabled_tools JSON NULL DEFAULT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uniq_ai_mcp_owner_url (owner_email, server_url(191)),
  KEY idx_ai_mcp_owner (owner_email)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
