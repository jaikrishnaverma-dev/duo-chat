CREATE TABLE IF NOT EXISTS eco_auth_tx (
  state VARCHAR(128) NOT NULL,
  verifier VARCHAR(255) NOT NULL,
  return_to VARCHAR(512) NOT NULL DEFAULT '/',
  expires_at DATETIME(3) NOT NULL,
  used_at DATETIME(3) NULL DEFAULT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (state),
  KEY idx_eco_auth_tx_expires (expires_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
