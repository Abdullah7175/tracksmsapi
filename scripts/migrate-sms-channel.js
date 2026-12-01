'use strict';

/**
 * Additive, idempotent migration for SMS channel feature.
 * Safe to run multiple times. Does NOT drop/rename/alter existing column types.
 */

require('dotenv').config();
const mysql = require('mysql2/promise');

function stripQuotes(s) {
  if (s == null) return '';
  const t = String(s).trim();
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
    return t.slice(1, -1);
  }
  return t;
}

async function addColumn(conn, table, column, ddl) {
  const [cols] = await conn.query(
    `SELECT COUNT(*) AS c FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?`,
    [table, column]
  );
  if (Number(cols[0].c) > 0) {
    console.log(`[migrate-sms] ${table}.${column} already exists`);
    return;
  }
  await conn.query(`ALTER TABLE \`${table}\` ADD COLUMN ${ddl}`);
  console.log(`[migrate-sms] added ${table}.${column}`);
}

async function main() {
  const host = process.env.APP_DB_HOST || '127.0.0.1';
  const port = parseInt(process.env.APP_DB_PORT || '3306', 10);
  const database = process.env.APP_DB_NAME || 'test';
  const user = process.env.APP_DB_USER || 'root';
  const password = stripQuotes(process.env.APP_DB_PASSWORD);

  const conn = await mysql.createConnection({
    host,
    port,
    user,
    password,
    database,
    multipleStatements: true,
    charset: 'utf8mb4',
  });
  console.log(`[migrate-sms] ${user}@${host}:${port}/${database}`);

  await conn.query(`
    CREATE TABLE IF NOT EXISTS sms_gateways (
      id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      name VARCHAR(64) NOT NULL,
      base_url VARCHAR(255) NOT NULL,
      username VARCHAR(128) NOT NULL DEFAULT '',
      password VARCHAR(255) NOT NULL DEFAULT '',
      sim_slot INT NULL,
      enabled TINYINT(1) NOT NULL DEFAULT 1,
      daily_limit INT UNSIGNED NOT NULL DEFAULT 300,
      priority INT NOT NULL DEFAULT 100,
      payload_format VARCHAR(32) NOT NULL DEFAULT 'textMessage',
      send_path VARCHAR(64) NOT NULL DEFAULT '/messages',
      health_path VARCHAR(64) NOT NULL DEFAULT '/',
      timeout_ms INT UNSIGNED NOT NULL DEFAULT 15000,
      last_health_ok TINYINT(1) NULL,
      last_health_at DATETIME NULL,
      last_error VARCHAR(255) NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      INDEX idx_sms_gw_enabled (enabled, priority)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);
  console.log('[migrate-sms] sms_gateways ok');

  await addColumn(conn, 'messages', 'channel', `channel VARCHAR(16) NULL`);
  await addColumn(conn, 'messages', 'fallback_from', `fallback_from VARCHAR(16) NULL`);
  await addColumn(conn, 'messages', 'sms_gateway_id', `sms_gateway_id INT NULL`);
  await addColumn(
    conn,
    'messages',
    'provider_message_id',
    `provider_message_id VARCHAR(100) NULL`
  );
  await addColumn(conn, 'messages', 'channel_error', `channel_error VARCHAR(255) NULL`);

  await addColumn(
    conn,
    'message_templates',
    'channel',
    `channel VARCHAR(16) NOT NULL DEFAULT 'whatsapp'`
  );
  await conn.query(
    `UPDATE message_templates SET channel = 'whatsapp' WHERE channel IS NULL OR channel = ''`
  );

  const defaults = [
    ['send_channel_mode', 'whatsapp', 'string'],
    ['hybrid_fallback_when_wa_unavailable', 'true', 'boolean'],
    ['sms_daily_limit', '300', 'number'],
    ['sms_min_delay_sec', '20', 'number'],
    ['sms_max_delay_sec', '45', 'number'],
    ['sms_batch_pause_after', '40', 'number'],
    ['sms_batch_pause_min', '3', 'number'],
    ['sms_batch_pause_max', '6', 'number'],
    ['sms_send_start_hour', '9', 'number'],
    ['sms_send_end_hour', '18', 'number'],
    ['sms_circuit_breaker_failures', '5', 'number'],
    ['sms_status_tracking', 'false', 'boolean'],
    ['sms_webhook_secret', '', 'string'],
    ['sms_payload_format', 'textMessage', 'string'],
    ['company_name', 'TrackSMS technical team', 'string'],
    ['support_phone', '', 'string'],
  ];
  for (const [key, value, type] of defaults) {
    await conn.query(
      `INSERT IGNORE INTO app_settings (setting_key, setting_value, value_type)
       VALUES (?, ?, ?)`,
      [key, value, type]
    );
  }
  console.log('[migrate-sms] settings defaults ok');

  const [smsTpl] = await conn.query(
    `SELECT COUNT(*) AS c FROM message_templates WHERE channel = 'sms'`
  );
  if (Number(smsTpl[0].c) === 0) {
    const seeds = [
      [
        'sms_en_v1',
        'Dear customer, your tracker {{objects}} offline since {{since}}. Contact {{company}} {{support_phone}}.',
      ],
      [
        'sms_en_v2',
        'Service notice: {{objects}} GPS offline since {{since}}. Please call {{company}} {{support_phone}}.',
      ],
      [
        'sms_roman_v1',
        'Assalam o Alaikum, tracker {{objects}} {{since}} se offline hai. Rabta: {{company}} {{support_phone}}.',
      ],
    ];
    for (const [name, body] of seeds) {
      await conn.query(
        `INSERT INTO message_templates (name, body, lang, active, weight, channel)
         VALUES (?, ?, 'en', 1, 1, 'sms')`,
        [name, body]
      );
    }
    console.log('[migrate-sms] seeded SMS templates');
  }

  await conn.end();
  console.log('[migrate-sms] done');
}

main().catch((err) => {
  console.error('[migrate-sms] FAILED', err.message);
  process.exit(1);
});
