-- TrackSMS API schema (MySQL). Applied by scripts/migrate.js
-- App DB only — never write to the live GPS database.

CREATE TABLE IF NOT EXISTS users (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  username VARCHAR(64) NOT NULL UNIQUE,
  password_hash VARCHAR(255) NOT NULL,
  role ENUM('admin','operator') NOT NULL DEFAULT 'admin',
  active TINYINT(1) NOT NULL DEFAULT 1,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS wa_sessions (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  label VARCHAR(64) NOT NULL DEFAULT 'default',
  state VARCHAR(32) NOT NULL DEFAULT 'disconnected',
  last_qr_at DATETIME NULL,
  ready_at DATETIME NULL,
  last_error TEXT NULL,
  meta_json JSON NULL,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS wa_accounts (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  client_id VARCHAR(64) NOT NULL UNIQUE,
  label VARCHAR(64) NOT NULL,
  phone VARCHAR(32) NULL,
  push_name VARCHAR(128) NULL,
  state VARCHAR(32) NOT NULL DEFAULT 'disconnected',
  is_default TINYINT(1) NOT NULL DEFAULT 0,
  enabled TINYINT(1) NOT NULL DEFAULT 1,
  last_qr_at DATETIME NULL,
  ready_at DATETIME NULL,
  last_error TEXT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS app_settings (
  setting_key VARCHAR(64) NOT NULL PRIMARY KEY,
  setting_value TEXT NOT NULL,
  value_type ENUM('string','number','boolean','json') NOT NULL DEFAULT 'string',
  label VARCHAR(128) NULL,
  description VARCHAR(255) NULL,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS daily_counters (
  day_key VARCHAR(32) NOT NULL PRIMARY KEY COMMENT 'YYYY-MM-DD or YYYY-MM-DD#wa#<id>',
  sent_count INT UNSIGNED NOT NULL DEFAULT 0,
  limit_applied INT UNSIGNED NOT NULL DEFAULT 0,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS warmup_state (
  id TINYINT UNSIGNED NOT NULL PRIMARY KEY DEFAULT 1,
  first_send_day CHAR(10) NULL COMMENT 'YYYY-MM-DD when first real send happened',
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS worker_state (
  id TINYINT UNSIGNED NOT NULL PRIMARY KEY DEFAULT 1,
  paused TINYINT(1) NOT NULL DEFAULT 0,
  pause_reason VARCHAR(255) NULL,
  consecutive_failures INT UNSIGNED NOT NULL DEFAULT 0,
  messages_since_batch_pause INT UNSIGNED NOT NULL DEFAULT 0,
  next_batch_pause_at INT UNSIGNED NULL,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS message_templates (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(64) NOT NULL,
  body TEXT NOT NULL,
  lang CHAR(2) NOT NULL DEFAULT 'en',
  active TINYINT(1) NOT NULL DEFAULT 1,
  weight INT UNSIGNED NOT NULL DEFAULT 1,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_templates_lang_active (lang, active)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS opt_outs (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  phone VARCHAR(20) NOT NULL UNIQUE,
  reason VARCHAR(64) NULL,
  source VARCHAR(32) NOT NULL DEFAULT 'reply',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS messages (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  phone VARCHAR(20) NOT NULL,
  text TEXT NOT NULL,
  reference VARCHAR(128) NULL,
  object_imeis TEXT NULL COMMENT 'comma-separated IMEIs covered by this message',
  object_names TEXT NULL COMMENT 'human names / plates for template',
  status ENUM('pending','sending','sent','failed','skipped','cancelled') NOT NULL DEFAULT 'pending',
  attempts TINYINT UNSIGNED NOT NULL DEFAULT 0,
  max_attempts TINYINT UNSIGNED NOT NULL DEFAULT 2,
  force_send TINYINT(1) NOT NULL DEFAULT 0,
  dry_run TINYINT(1) NOT NULL DEFAULT 0,
  error_reason VARCHAR(255) NULL,
  template_id INT UNSIGNED NULL,
  campaign_week CHAR(10) NULL COMMENT 'week sheet key YYYY-MM-DD (Monday)',
  dedup_key VARCHAR(64) NULL,
  sent_at DATETIME NULL,
  next_attempt_at DATETIME NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_messages_status_next (status, next_attempt_at, id),
  INDEX idx_messages_phone_sent (phone, sent_at),
  INDEX idx_messages_dedup (dedup_key, created_at),
  INDEX idx_messages_campaign (campaign_week, status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS customer_sends (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  phone VARCHAR(20) NOT NULL,
  last_sent_at DATETIME NOT NULL,
  last_message_id BIGINT UNSIGNED NULL,
  object_imeis TEXT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_customer_phone (phone),
  INDEX idx_customer_last_sent (last_sent_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS offline_sheet (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  week_key CHAR(10) NOT NULL COMMENT 'Monday YYYY-MM-DD Asia/Karachi',
  phone VARCHAR(20) NOT NULL,
  phone_raw VARCHAR(50) NULL,
  object_count INT UNSIGNED NOT NULL DEFAULT 1,
  object_imeis TEXT NOT NULL,
  object_names TEXT NOT NULL,
  oldest_offline_at DATETIME NULL,
  newest_offline_at DATETIME NULL,
  eligible TINYINT(1) NOT NULL DEFAULT 1,
  skip_reason VARCHAR(128) NULL,
  queued_message_id BIGINT UNSIGNED NULL,
  status ENUM('open','queued','sent','skipped','blocked') NOT NULL DEFAULT 'open',
  synced_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_sheet_week_phone (week_key, phone),
  INDEX idx_sheet_status (week_key, status, eligible)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Per-object snapshot from last sync (app DB only — portal never hits live gs for this list)
CREATE TABLE IF NOT EXISTS offline_sync_objects (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  week_key CHAR(10) NOT NULL,
  imei VARCHAR(32) NOT NULL,
  name VARCHAR(255) NULL,
  plate VARCHAR(64) NULL,
  phone_raw VARCHAR(80) NULL COMMENT 'Transport model field as stored in GPS',
  phone VARCHAR(20) NULL COMMENT 'normalized when valid',
  phone_status ENUM('ready','invalid_phone','no_phone') NOT NULL DEFAULT 'no_phone',
  skip_reason VARCHAR(64) NULL,
  dt_server DATETIME NULL,
  offline_hours DECIMAL(10,1) NULL,
  synced_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uq_sync_obj_week_imei (week_key, imei),
  INDEX idx_sync_obj_status (week_key, phone_status),
  INDEX idx_sync_obj_synced (synced_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS audit_logs (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  level VARCHAR(16) NOT NULL DEFAULT 'info',
  event VARCHAR(64) NOT NULL,
  detail TEXT NULL,
  phone_masked VARCHAR(32) NULL,
  meta_json JSON NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_audit_event (event, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

INSERT IGNORE INTO warmup_state (id, first_send_day) VALUES (1, NULL);
INSERT IGNORE INTO worker_state (id, paused, pause_reason, consecutive_failures, messages_since_batch_pause)
  VALUES (1, 0, NULL, 0, 0);
INSERT IGNORE INTO wa_sessions (id, label, state) VALUES (1, 'default', 'disconnected');
