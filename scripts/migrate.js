'use strict';

require('dotenv').config();
const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');
const bcrypt = require('bcryptjs');

function stripQuotes(s) {
  if (s == null) return '';
  const t = String(s).trim();
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
    return t.slice(1, -1);
  }
  return t;
}

async function main() {
  const host = process.env.APP_DB_HOST || '127.0.0.1';
  const port = parseInt(process.env.APP_DB_PORT || '3306', 10);
  const database = process.env.APP_DB_NAME || 'test';
  const user = process.env.APP_DB_USER || 'root';
  const password = stripQuotes(process.env.APP_DB_PASSWORD);

  console.log(`[migrate] connecting ${user}@${host}:${port}/${database}`);

  const conn = await mysql.createConnection({
    host,
    port,
    user,
    password,
    multipleStatements: true,
    charset: 'utf8mb4',
  });

  await conn.query(
    `CREATE DATABASE IF NOT EXISTS \`${database}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`
  );
  await conn.query(`USE \`${database}\``);

  const schemaPath = path.join(__dirname, '..', 'src', 'db', 'schema.sql');
  const sql = fs.readFileSync(schemaPath, 'utf8');
  await conn.query(sql);
  console.log('[migrate] schema applied');

  // Seed admin user if empty
  const [users] = await conn.query('SELECT COUNT(*) AS c FROM users');
  if (users[0].c === 0) {
    const username = process.env.PORTAL_USER || 'admin';
    const plain = process.env.PORTAL_PASSWORD || 'changeme';
    const hash = await bcrypt.hash(plain, 10);
    await conn.query(
      'INSERT INTO users (username, password_hash, role) VALUES (?, ?, ?)',
      [username, hash, 'admin']
    );
    console.log(`[migrate] seeded portal user: ${username}`);
  }

  // Seed templates if handled by ensureDefaultTemplates at runtime; optional here
  const [tpl] = await conn.query('SELECT COUNT(*) AS c FROM message_templates');
  if (tpl[0].c === 0) {
    const templates = [
      [
        'offline_v1',
        'Dear Customer, your vehicle tracker {{objects}} has been offline since {{since}}. Please contact our technical team for a checkup.',
      ],
      [
        'offline_v2',
        'Assalam-o-Alaikum, tracker {{objects}} is offline since {{since}}. Kindly reach our technical team so we can check the device.',
      ],
      [
        'offline_v3',
        'Hello, we noticed {{objects}} has not reported GPS data since {{since}}. Please contact our support team for assistance.',
      ],
      [
        'offline_v4',
        'Service notice: {{objects}} tracker offline since {{since}}. Contact our technical team for a checkup at your earliest convenience.',
      ],
      [
        'offline_v5',
        'Reminder: Your tracker {{objects}} went offline on {{since}}. Please get in touch with our technical team for inspection.',
      ],
    ];
    for (const [name, body] of templates) {
      await conn.query(
        'INSERT INTO message_templates (name, body, active, weight) VALUES (?, ?, 1, 1)',
        [name, body]
      );
    }
    console.log('[migrate] seeded message templates');
  }

  await conn.end();
  console.log('[migrate] done');
}

main().catch((err) => {
  console.error('[migrate] FAILED', err.message);
  process.exit(1);
});
