'use strict';

/**
 * Logical backup of app tables via mysqldump if available,
 * otherwise JSON dump of key tables.
 */
require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const mysql = require('mysql2/promise');

function stripQuotes(s) {
  if (s == null) return '';
  const t = String(s).trim();
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
    return t.slice(1, -1);
  }
  return t;
}

async function jsonBackup(dir) {
  const conn = await mysql.createConnection({
    host: process.env.APP_DB_HOST || '127.0.0.1',
    port: parseInt(process.env.APP_DB_PORT || '3306', 10),
    user: process.env.APP_DB_USER || 'root',
    password: stripQuotes(process.env.APP_DB_PASSWORD),
    database: process.env.APP_DB_NAME || 'test',
  });
  const tables = [
    'messages',
    'customer_sends',
    'opt_outs',
    'offline_sheet',
    'daily_counters',
    'worker_state',
    'warmup_state',
    'audit_logs',
    'message_templates',
    'users',
  ];
  const out = {};
  for (const t of tables) {
    try {
      const [rows] = await conn.query(`SELECT * FROM \`${t}\``);
      out[t] = rows;
    } catch (err) {
      out[t] = { error: err.message };
    }
  }
  await conn.end();
  const file = path.join(dir, `backup-${Date.now()}.json`);
  fs.writeFileSync(file, JSON.stringify(out));
  return file;
}

function pruneOld(dir, keep = 7) {
  const files = fs
    .readdirSync(dir)
    .filter((f) => f.startsWith('backup-'))
    .map((f) => ({ f, t: fs.statSync(path.join(dir, f)).mtimeMs }))
    .sort((a, b) => b.t - a.t);
  for (const old of files.slice(keep)) {
    fs.unlinkSync(path.join(dir, old.f));
  }
}

async function main() {
  const dir = path.join(__dirname, '..', 'backups');
  fs.mkdirSync(dir, { recursive: true });

  const file = await jsonBackup(dir);
  console.log('backup written', file);
  pruneOld(dir, 7);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
