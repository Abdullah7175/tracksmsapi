'use strict';

/**
 * Runtime settings: .env provides defaults; portal/DB overrides take priority.
 * Secrets and bind/DB credentials stay in .env only.
 */

const { config } = require('./config');
const { queryApp } = require('./db');
const logger = require('./utils/logger');

const DEFINITIONS = [
  { key: 'dry_run', type: 'boolean', label: 'Dry run mode', description: 'Simulate sends without WhatsApp', def: () => config.dryRun },
  { key: 'daily_limit', type: 'number', label: 'Daily send limit', description: 'Hard cap per calendar day (Karachi)', def: () => config.dailyLimit },
  { key: 'offline_hours', type: 'number', label: 'Offline threshold (hours)', description: 'Trackers silent longer than this are eligible', def: () => config.offlineHours },
  { key: 'dedup_days', type: 'number', label: 'Customer cooldown (days)', description: 'Do not message same customer again within this many days', def: () => config.dedupDays },
  { key: 'min_resend_days', type: 'number', label: 'Minimum resend gap (days)', description: 'Absolute minimum days before same customer', def: () => config.minResendDays },
  { key: 'default_country_code', type: 'string', label: 'Default country code', description: 'e.g. 92 for Pakistan', def: () => config.defaultCountryCode },
  { key: 'min_delay_sec', type: 'number', label: 'Min delay between messages (sec)', def: () => config.minDelaySec },
  { key: 'max_delay_sec', type: 'number', label: 'Max delay between messages (sec)', def: () => config.maxDelaySec },
  { key: 'send_start_hour', type: 'number', label: 'Send window start hour', description: '0-23 in Asia/Karachi', def: () => config.sendStartHour },
  { key: 'send_end_hour', type: 'number', label: 'Send window end hour', description: '0-23 in Asia/Karachi', def: () => config.sendEndHour },
  { key: 'warmup_enabled', type: 'boolean', label: 'Warmup enabled', def: () => config.warmupEnabled },
  { key: 'warmup_day1', type: 'number', label: 'Warmup day 1 limit', def: () => config.warmup[1] },
  { key: 'warmup_day2', type: 'number', label: 'Warmup day 2 limit', def: () => config.warmup[2] },
  { key: 'warmup_day3', type: 'number', label: 'Warmup day 3 limit', def: () => config.warmup[3] },
  { key: 'warmup_day4', type: 'number', label: 'Warmup day 4 limit', def: () => config.warmup[4] },
  { key: 'batch_pause_every_min', type: 'number', label: 'Batch pause every (min messages)', def: () => config.batchPauseEveryMin },
  { key: 'batch_pause_every_max', type: 'number', label: 'Batch pause every (max messages)', def: () => config.batchPauseEveryMax },
  { key: 'batch_pause_min_sec', type: 'number', label: 'Batch pause min (sec)', def: () => config.batchPauseMinSec },
  { key: 'batch_pause_max_sec', type: 'number', label: 'Batch pause max (sec)', def: () => config.batchPauseMaxSec },
  { key: 'typing_min_sec', type: 'number', label: 'Typing indicator min (sec)', def: () => config.typingMinSec },
  { key: 'typing_max_sec', type: 'number', label: 'Typing indicator max (sec)', def: () => config.typingMaxSec },
  { key: 'opt_out_footer', type: 'string', label: 'Opt-out footer text', def: () => config.optOutFooter },
  {
    key: 'message_lang',
    type: 'string',
    label: 'Message language',
    description: 'ur = Urdu templates, en = English templates (use Templates page switch)',
    def: () => 'ur',
  },
  {
    key: 'templates_pack_version',
    type: 'number',
    label: 'Templates pack version',
    description: 'Internal — stock template rewrite version (do not edit)',
    def: () => 0,
  },
  { key: 'circuit_breaker_failures', type: 'number', label: 'Circuit breaker failures', def: () => config.circuitBreakerFailures },
  {
    key: 'sheet_sync_cron',
    type: 'string',
    label: 'Sheet sync cron',
    description: 'When to read live gs DB (default 08:00, 18:00, 00:00 Karachi)',
    def: () => config.sheetSyncCron,
  },
  {
    key: 'sheet_auto_queue',
    type: 'boolean',
    label: 'Auto-queue after sheet sync',
    description: 'If on, eligible rows are queued automatically after sync (sending still needs Start)',
    def: () => config.sheetAutoQueue,
  },
  { key: 'print_qr_terminal', type: 'boolean', label: 'Print QR in terminal', description: 'Keep off — use portal WhatsApp page', def: () => false },
  { key: 'wa_auto_restore', type: 'boolean', label: 'Restore WhatsApp sessions on startup', def: () => true },
  {
    key: 'worker_start_paused',
    type: 'boolean',
    label: 'Start sending paused',
    description: 'On boot, do not send until you click Start sending',
    def: () => true,
  },
  {
    key: 'sheet_sync_on_startup',
    type: 'boolean',
    label: 'Sync offline sheet on startup',
    description: 'Keep OFF so gs DB is not hit on every app restart (use schedule or Sync button)',
    def: () => false,
  },
  {
    key: 'daily_limit_per_whatsapp',
    type: 'boolean',
    label: 'Daily limit per WhatsApp number',
    description: 'If ON, each connected WhatsApp has its own daily cap (2 numbers ≈ 2× limit). If OFF, one shared cap.',
    def: () => true,
  },
  // ── SMS channel (additive; default mode keeps WhatsApp-only behavior) ──
  {
    key: 'send_channel_mode',
    type: 'string',
    label: 'Sending channel mode',
    description: 'whatsapp (default) | sms | hybrid — hybrid tries WhatsApp first then SMS fallback',
    def: () => 'whatsapp',
  },
  {
    key: 'hybrid_fallback_when_wa_unavailable',
    type: 'boolean',
    label: 'Hybrid: SMS when WhatsApp unavailable',
    description: 'If ON, hybrid mode falls back to SMS when WA not ready / quota / circuit',
    def: () => true,
  },
  {
    key: 'sms_daily_limit',
    type: 'number',
    label: 'SMS daily limit (global)',
    description: 'Hard cap for SMS channel per calendar day (Karachi)',
    def: () => 300,
  },
  { key: 'sms_min_delay_sec', type: 'number', label: 'SMS min delay (sec)', def: () => 20 },
  { key: 'sms_max_delay_sec', type: 'number', label: 'SMS max delay (sec)', def: () => 45 },
  {
    key: 'sms_batch_pause_after',
    type: 'number',
    label: 'SMS batch pause after N messages',
    def: () => 40,
  },
  {
    key: 'sms_batch_pause_min',
    type: 'number',
    label: 'SMS batch pause min (minutes)',
    def: () => 3,
  },
  {
    key: 'sms_batch_pause_max',
    type: 'number',
    label: 'SMS batch pause max (minutes)',
    def: () => 6,
  },
  {
    key: 'sms_send_start_hour',
    type: 'number',
    label: 'SMS send window start hour',
    description: 'Blank/same as WhatsApp window if unset in UI — default 9',
    def: () => 9,
  },
  {
    key: 'sms_send_end_hour',
    type: 'number',
    label: 'SMS send window end hour',
    def: () => 18,
  },
  {
    key: 'sms_circuit_breaker_failures',
    type: 'number',
    label: 'SMS circuit breaker failures',
    def: () => 5,
  },
  {
    key: 'sms_status_tracking',
    type: 'boolean',
    label: 'SMS delivery status tracking',
    description: 'Accept gateway webhooks / poll delivery status',
    def: () => false,
  },
  {
    key: 'sms_webhook_secret',
    type: 'string',
    label: 'SMS webhook shared secret',
    description: 'Header X-SMS-Webhook-Secret for POST /api/sms/webhook',
    def: () => '',
  },
  {
    key: 'sms_payload_format',
    type: 'string',
    label: 'Default SMS gateway payload format',
    description: 'textMessage (newer) or legacy',
    def: () => 'textMessage',
  },
  {
    key: 'company_name',
    type: 'string',
    label: 'Company name (SMS templates)',
    def: () => 'TrackSMS technical team',
  },
  {
    key: 'support_phone',
    type: 'string',
    label: 'Support phone (SMS templates)',
    def: () => '',
  },
];

const cache = new Map();
let loaded = false;

function coerce(type, raw) {
  if (type === 'boolean') {
    if (typeof raw === 'boolean') return raw;
    return ['1', 'true', 'yes', 'on'].includes(String(raw).toLowerCase());
  }
  if (type === 'number') {
    const n = Number(raw);
    return Number.isFinite(n) ? n : 0;
  }
  return String(raw ?? '');
}

function serialize(type, value) {
  if (type === 'boolean') return value ? 'true' : 'false';
  if (type === 'number') return String(Number(value));
  return String(value ?? '');
}

async function ensureTable() {
  await queryApp(`
    CREATE TABLE IF NOT EXISTS app_settings (
      setting_key VARCHAR(64) NOT NULL PRIMARY KEY,
      setting_value TEXT NOT NULL,
      value_type ENUM('string','number','boolean','json') NOT NULL DEFAULT 'string',
      label VARCHAR(128) NULL,
      description VARCHAR(255) NULL,
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);
}

async function load() {
  await ensureTable();
  cache.clear();
  for (const d of DEFINITIONS) {
    cache.set(d.key, coerce(d.type, d.def()));
  }
  const [rows] = await queryApp('SELECT setting_key, setting_value, value_type FROM app_settings');
  for (const r of rows) {
    const def = DEFINITIONS.find((d) => d.key === r.setting_key);
    if (!def) continue;
    cache.set(r.setting_key, coerce(def.type, r.setting_value));
  }
  loaded = true;
  logger.info({ count: cache.size }, 'settings loaded');
  return getAll();
}

function get(key) {
  if (!loaded) {
    const def = DEFINITIONS.find((d) => d.key === key);
    return def ? coerce(def.type, def.def()) : undefined;
  }
  return cache.get(key);
}

function getAll() {
  return DEFINITIONS.map((d) => ({
    key: d.key,
    type: d.type,
    label: d.label,
    description: d.description || '',
    value: get(d.key),
    defaultValue: coerce(d.type, d.def()),
  }));
}

async function setMany(updates) {
  const applied = [];
  for (const [key, value] of Object.entries(updates || {})) {
    const def = DEFINITIONS.find((d) => d.key === key);
    if (!def) continue;
    const coerced = coerce(def.type, value);
    // Basic validation
    if (def.type === 'number' && !Number.isFinite(coerced)) continue;
    if (key === 'daily_limit' && (coerced < 1 || coerced > 2000)) {
      throw Object.assign(new Error('daily_limit must be 1-2000'), { status: 400 });
    }
    if (key === 'send_start_hour' || key === 'send_end_hour') {
      if (coerced < 0 || coerced > 23) throw Object.assign(new Error(`${key} must be 0-23`), { status: 400 });
    }
    await queryApp(
      `INSERT INTO app_settings (setting_key, setting_value, value_type, label, description)
       VALUES (?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value), value_type = VALUES(value_type),
         label = VALUES(label), description = VALUES(description)`,
      [key, serialize(def.type, coerced), def.type, def.label, def.description || null]
    );
    cache.set(key, coerced);
    applied.push({ key, value: coerced });
  }
  loaded = true;
  return applied;
}

/** Snapshot used by worker / campaign (merged). */
function runtime() {
  return {
    dryRun: Boolean(get('dry_run')),
    dailyLimit: Number(get('daily_limit')),
    offlineHours: Number(get('offline_hours')),
    dedupDays: Number(get('dedup_days')),
    minResendDays: Number(get('min_resend_days')),
    defaultCountryCode: String(get('default_country_code')),
    minDelaySec: Number(get('min_delay_sec')),
    maxDelaySec: Number(get('max_delay_sec')),
    sendStartHour: Number(get('send_start_hour')),
    sendEndHour: Number(get('send_end_hour')),
    warmupEnabled: Boolean(get('warmup_enabled')),
    warmup: {
      1: Number(get('warmup_day1')),
      2: Number(get('warmup_day2')),
      3: Number(get('warmup_day3')),
      4: Number(get('warmup_day4')),
    },
    batchPauseEveryMin: Number(get('batch_pause_every_min')),
    batchPauseEveryMax: Number(get('batch_pause_every_max')),
    batchPauseMinSec: Number(get('batch_pause_min_sec')),
    batchPauseMaxSec: Number(get('batch_pause_max_sec')),
    typingMinSec: Number(get('typing_min_sec')),
    typingMaxSec: Number(get('typing_max_sec')),
    optOutFooter: String(get('opt_out_footer') || ''),
    messageLang: String(get('message_lang') || 'ur') === 'en' ? 'en' : 'ur',
    circuitBreakerFailures: Number(get('circuit_breaker_failures')),
    sheetSyncCron: String(get('sheet_sync_cron')),
    sheetAutoQueue: Boolean(get('sheet_auto_queue')),
    printQrTerminal: Boolean(get('print_qr_terminal')),
    waAutoRestore: Boolean(get('wa_auto_restore')),
    workerStartPaused: Boolean(get('worker_start_paused')),
    sheetSyncOnStartup: Boolean(get('sheet_sync_on_startup')),
    dailyLimitPerWhatsapp: Boolean(get('daily_limit_per_whatsapp')),
  };
}

/**
 * Safe config packs by how many WhatsApp numbers you will connect.
 * Per-number warmup stays low; with daily_limit_per_whatsapp ON, total ≈ limit × WA count.
 */
const WA_PRESETS = {
  wa1: {
    label: '1 WhatsApp (safest while restricted / single phone)',
    note: 'Day1≈12 LIVE new chats. Keep office number quiet after ban.',
    settings: {
      dry_run: false,
      daily_limit: 45,
      min_delay_sec: 90,
      max_delay_sec: 180,
      warmup_enabled: true,
      warmup_day1: 12,
      warmup_day2: 18,
      warmup_day3: 28,
      warmup_day4: 40,
      batch_pause_every_min: 8,
      batch_pause_every_max: 12,
      batch_pause_min_sec: 300,
      batch_pause_max_sec: 600,
      typing_min_sec: 3,
      typing_max_sec: 8,
      daily_limit_per_whatsapp: true,
      worker_start_paused: true,
      sheet_auto_queue: false,
    },
  },
  wa2: {
    label: '2 WhatsApp (round-robin A→B→A…)',
    note: 'Each number gets its own cap. Day1 total ≈ 20 if both online.',
    settings: {
      dry_run: false,
      daily_limit: 50,
      min_delay_sec: 100,
      max_delay_sec: 200,
      warmup_enabled: true,
      warmup_day1: 10,
      warmup_day2: 16,
      warmup_day3: 25,
      warmup_day4: 35,
      batch_pause_every_min: 8,
      batch_pause_every_max: 12,
      batch_pause_min_sec: 300,
      batch_pause_max_sec: 600,
      typing_min_sec: 3,
      typing_max_sec: 8,
      daily_limit_per_whatsapp: true,
      worker_start_paused: true,
      sheet_auto_queue: false,
    },
  },
  wa3: {
    label: '3 WhatsApp (A→B→C→A…)',
    note: 'Day1 total ≈ 24 across 3 numbers. Still cold-outreach risk.',
    settings: {
      dry_run: false,
      daily_limit: 55,
      min_delay_sec: 110,
      max_delay_sec: 210,
      warmup_enabled: true,
      warmup_day1: 8,
      warmup_day2: 14,
      warmup_day3: 22,
      warmup_day4: 32,
      batch_pause_every_min: 9,
      batch_pause_every_max: 14,
      batch_pause_min_sec: 300,
      batch_pause_max_sec: 600,
      typing_min_sec: 3,
      typing_max_sec: 8,
      daily_limit_per_whatsapp: true,
      worker_start_paused: true,
      sheet_auto_queue: false,
    },
  },
  wa4: {
    label: '4 WhatsApp (A→B→C→D→A…)',
    note: 'Day1 total ≈ 32. Prefer dedicated numbers, not personal office line.',
    settings: {
      dry_run: false,
      daily_limit: 60,
      min_delay_sec: 120,
      max_delay_sec: 220,
      warmup_enabled: true,
      warmup_day1: 8,
      warmup_day2: 12,
      warmup_day3: 20,
      warmup_day4: 30,
      batch_pause_every_min: 10,
      batch_pause_every_max: 15,
      batch_pause_min_sec: 360,
      batch_pause_max_sec: 720,
      typing_min_sec: 3,
      typing_max_sec: 8,
      daily_limit_per_whatsapp: true,
      worker_start_paused: true,
      sheet_auto_queue: false,
    },
  },
};

function listPresets() {
  return Object.entries(WA_PRESETS).map(([id, p]) => ({
    id,
    label: p.label,
    note: p.note,
    settings: p.settings,
  }));
}

async function applyPreset(id) {
  const pack = WA_PRESETS[id];
  if (!pack) {
    throw Object.assign(new Error(`Unknown preset: ${id}`), { status: 404 });
  }
  const applied = await setMany(pack.settings);
  return { id, label: pack.label, note: pack.note, applied };
}

module.exports = {
  DEFINITIONS,
  WA_PRESETS,
  load,
  get,
  getAll,
  setMany,
  runtime,
  listPresets,
  applyPreset,
};
