'use strict';

require('dotenv').config();
const path = require('path');
const crypto = require('crypto');

const PROJECT_ROOT = path.resolve(__dirname, '..');

function envBool(name, def = false) {
  const v = process.env[name];
  if (v == null || v === '') return def;
  return ['1', 'true', 'yes', 'on'].includes(String(v).toLowerCase());
}

function envInt(name, def) {
  const n = parseInt(process.env[name] || '', 10);
  return Number.isFinite(n) ? n : def;
}

function stripQuotes(s) {
  if (s == null) return '';
  const t = String(s).trim();
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
    return t.slice(1, -1);
  }
  return t;
}

const API_KEY = String(process.env.API_KEY || '').trim();
if (!API_KEY || API_KEY.length < 32) {
  console.error('[fatal] API_KEY missing or shorter than 32 characters. Refusing to start.');
  process.exit(1);
}

const config = {
  host: process.env.HOST || '127.0.0.1',
  port: envInt('PORT', 4050),
  nodeEnv: process.env.NODE_ENV || 'development',
  tz: process.env.TZ || 'Asia/Karachi',
  apiKey: API_KEY,
  apiKeyBuf: Buffer.from(API_KEY),

  portalUser: process.env.PORTAL_USER || 'admin',
  portalPassword: process.env.PORTAL_PASSWORD || '',
  portalPasswordHash: process.env.PORTAL_PASSWORD_HASH || '',

  appDb: {
    host: process.env.APP_DB_HOST || '127.0.0.1',
    port: envInt('APP_DB_PORT', 3306),
    database: process.env.APP_DB_NAME || 'test',
    user: process.env.APP_DB_USER || 'root',
    password: stripQuotes(process.env.APP_DB_PASSWORD),
  },

  gpsDb: {
    host: process.env.GPS_DB_HOST || '127.0.0.1',
    port: envInt('GPS_DB_PORT', 3306),
    database: process.env.GPS_DB_NAME || 'gs',
    user: process.env.GPS_DB_USER || 'root',
    password: stripQuotes(process.env.GPS_DB_PASSWORD),
  },

  offlineHours: envInt('OFFLINE_HOURS', 48),

  dryRun: envBool('DRY_RUN', true),
  dailyLimit: envInt('DAILY_LIMIT', 499),
  defaultCountryCode: String(process.env.DEFAULT_COUNTRY_CODE || '92'),
  dedupDays: envInt('DEDUP_DAYS', 7),
  minResendDays: envInt('MIN_RESEND_DAYS', 4),
  minDelaySec: envInt('MIN_DELAY_SEC', 25),
  maxDelaySec: envInt('MAX_DELAY_SEC', 75),
  sendStartHour: envInt('SEND_START_HOUR', 9),
  sendEndHour: envInt('SEND_END_HOUR', 18),

  warmupEnabled: envBool('WARMUP_ENABLED', true),
  warmup: {
    1: envInt('WARMUP_DAY1', 50),
    2: envInt('WARMUP_DAY2', 100),
    3: envInt('WARMUP_DAY3', 200),
    4: envInt('WARMUP_DAY4', 350),
  },

  batchPauseEveryMin: envInt('BATCH_PAUSE_EVERY_MIN', 25),
  batchPauseEveryMax: envInt('BATCH_PAUSE_EVERY_MAX', 40),
  batchPauseMinSec: envInt('BATCH_PAUSE_MIN_SEC', 180),
  batchPauseMaxSec: envInt('BATCH_PAUSE_MAX_SEC', 480),
  typingMinSec: envInt('TYPING_MIN_SEC', 2),
  typingMaxSec: envInt('TYPING_MAX_SEC', 5),
  optOutFooter: process.env.OPT_OUT_FOOTER || '',
  circuitBreakerFailures: envInt('CIRCUIT_BREAKER_FAILURES', 5),

  // Default: 08:00, 18:00, 00:00 Asia/Karachi — not continuous
  sheetSyncCron: process.env.SHEET_SYNC_CRON || '0 8,18,0 * * *',
  sheetAutoQueue: envBool('SHEET_AUTO_QUEUE', false),

  // Always absolute so pm2 restarts never lose LocalAuth under a different cwd
  waSessionPath: path.isAbsolute(process.env.WA_SESSION_PATH || '')
    ? process.env.WA_SESSION_PATH
    : path.resolve(PROJECT_ROOT, process.env.WA_SESSION_PATH || '.wwebjs_auth'),
  projectRoot: PROJECT_ROOT,
  puppeteerNoSandbox: envBool('PUPPETEER_NO_SANDBOX', false),
};

function timingSafeEqualKey(provided) {
  if (provided == null) return false;
  const a = Buffer.from(String(provided));
  const b = config.apiKeyBuf;
  if (a.length !== b.length) {
    crypto.timingSafeEqual(b, b);
    return false;
  }
  return crypto.timingSafeEqual(a, b);
}

module.exports = { config, timingSafeEqualKey, envBool, envInt };
