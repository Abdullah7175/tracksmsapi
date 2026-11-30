'use strict';

const mysql = require('mysql2/promise');
const { config } = require('../config');
const logger = require('../utils/logger');

let appPool = null;
let gpsPool = null;

function createPool(cfg, label) {
  return mysql.createPool({
    host: cfg.host,
    port: cfg.port,
    database: cfg.database,
    user: cfg.user,
    password: cfg.password,
    charset: 'utf8mb4',
    // GPS gateway stores DATETIME as UTC; app DB uses Karachi wall-clock.
    timezone: label === 'gps' ? 'Z' : '+05:00',
    waitForConnections: true,
    // GPS: tiny pool, no keep-alive — connect only during scheduled/manual sync
    connectionLimit: label === 'gps' ? 2 : 20,
    queueLimit: 0,
    enableKeepAlive: label !== 'gps',
    keepAliveInitialDelay: 0,
    // Drop idle GPS connections quickly so we don't sit on the busy tracker DB
    idleTimeout: label === 'gps' ? 5000 : 60000,
    maxIdle: label === 'gps' ? 0 : 10,
    dateStrings: false,
  });
}

function getAppPool() {
  if (!appPool) appPool = createPool(config.appDb, 'app');
  return appPool;
}

function getGpsPool() {
  if (!gpsPool) gpsPool = createPool(config.gpsDb, 'gps');
  return gpsPool;
}

async function queryApp(sql, params) {
  return getAppPool().query(sql, params);
}

async function queryGps(sql, params) {
  return getGpsPool().query(sql, params);
}

async function withAppTransaction(fn) {
  const conn = await getAppPool().getConnection();
  try {
    await conn.beginTransaction();
    const result = await fn(conn);
    await conn.commit();
    return result;
  } catch (err) {
    try {
      await conn.rollback();
    } catch (_) {
      /* ignore */
    }
    throw err;
  } finally {
    conn.release();
  }
}

async function audit(event, detail, extra = {}) {
  try {
    await queryApp(
      `INSERT INTO audit_logs (level, event, detail, phone_masked, meta_json)
       VALUES (?, ?, ?, ?, ?)`,
      [
        extra.level || 'info',
        event,
        detail || null,
        extra.phoneMasked || null,
        extra.meta ? JSON.stringify(extra.meta) : null,
      ]
    );
  } catch (err) {
    logger.warn({ err: err.message, event }, 'audit insert failed');
  }
}

async function closePools() {
  const jobs = [];
  if (appPool) {
    jobs.push(appPool.end().catch(() => {}));
    appPool = null;
  }
  if (gpsPool) {
    jobs.push(gpsPool.end().catch(() => {}));
    gpsPool = null;
  }
  await Promise.all(jobs);
}

module.exports = {
  getAppPool,
  getGpsPool,
  queryApp,
  queryGps,
  withAppTransaction,
  audit,
  closePools,
};
