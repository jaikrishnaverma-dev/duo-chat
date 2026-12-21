CREATE TABLE IF NOT EXISTS user_contacts (
  owner_email VARCHAR(255) NOT NULL,
  contact_email VARCHAR(255) NOT NULL,
  saved_name VARCHAR(80) NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (owner_email, contact_email),
  KEY idx_user_contacts_owner (owner_email)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
