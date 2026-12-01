'use strict';

const express = require('express');
const { queryApp } = require('../db');
const { getState, isReady } = require('../whatsapp/client');
const { getQuotaStatus } = require('../queue/limits');
const { getWorkerState, isWorkerRunning } = require('../queue/worker');
const { config } = require('../config');
const settings = require('../settings');
const { isWithinSendingWindow, dayKey, weekKey } = require('../utils/time');

const router = express.Router();

async function checkDb(fn) {
  const started = Date.now();
  try {
    await fn();
    return { ok: true, latencyMs: Date.now() - started };
  } catch (err) {
    return { ok: false, latencyMs: Date.now() - started, error: err.message };
  }
}

async function ensureSyncMeta() {
  await queryApp(`
    CREATE TABLE IF NOT EXISTS sync_meta (
      id TINYINT UNSIGNED NOT NULL PRIMARY KEY DEFAULT 1,
      last_sync_at DATETIME NULL,
      week_key CHAR(10) NULL,
      gps_objects INT UNSIGNED NULL,
      gps_offline INT UNSIGNED NULL,
      gps_offline_sms_ready INT UNSIGNED NULL,
      invalid_phones INT UNSIGNED NULL,
      customers INT UNSIGNED NULL,
      inserted INT UNSIGNED NULL,
      updated INT UNSIGNED NULL,
      blocked INT UNSIGNED NULL,
      note VARCHAR(255) NULL,
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);
  for (const col of [
    'ALTER TABLE sync_meta ADD COLUMN gps_offline_sms_ready INT UNSIGNED NULL',
    'ALTER TABLE sync_meta ADD COLUMN invalid_phones INT UNSIGNED NULL',
  ]) {
    try {
      await queryApp(col);
    } catch (_) {}
  }
  await queryApp('INSERT IGNORE INTO sync_meta (id) VALUES (1)');
}

router.get('/', async (req, res, next) => {
  try {
    const rt = settings.runtime();
    const wa = getState();
    const quota = await getQuotaStatus();
    const worker = await getWorkerState();

    const [counts] = await queryApp(
      `SELECT status, COUNT(*) AS c FROM messages GROUP BY status`
    );
    const queue = { pending: 0, sending: 0, sent: 0, failed: 0, skipped: 0, cancelled: 0 };
    for (const r of counts) queue[r.status] = r.c;

    const wk = weekKey();
    const [sheet] = await queryApp(
      `SELECT status, COUNT(*) AS c FROM offline_sheet WHERE week_key = ? GROUP BY status`,
      [wk]
    );

    const appDb = await checkDb(() => queryApp('SELECT 1 AS ok'));

    // Do NOT query live gs_* on every dashboard refresh.
    // Counts come from last sheet sync (cached in app DB).
    await ensureSyncMeta();
    const [metaRows] = await queryApp('SELECT * FROM sync_meta WHERE id = 1');
    const meta = metaRows[0] || {};

    const gpsConfigured = Boolean(config.gpsDb.host && config.gpsDb.database);
    const hasSync = Boolean(meta.last_sync_at);

    res.json({
      ok: true,
      time: new Date().toISOString(),
      dayKey: dayKey(),
      weekKey: wk,
      dryRun: rt.dryRun,
      timezone: config.tz,
      sendingWindow: {
        startHour: rt.sendStartHour,
        endHour: rt.sendEndHour,
        openNow: isWithinSendingWindow(),
      },
      databases: {
        app: {
          ...appDb,
          host: config.appDb.host,
          name: config.appDb.database,
        },
        gps: {
          // "ok" means configured + we have a successful sync cache (not a live heavy query)
          ok: gpsConfigured && hasSync,
          idle: true,
          host: config.gpsDb.host,
          name: config.gpsDb.database,
          objects: meta.gps_objects ?? null,
          offlineApprox: meta.gps_offline ?? null,
          offlineSmsReady: meta.gps_offline_sms_ready ?? null,
          invalidPhones: meta.invalid_phones ?? null,
          offlineHours: rt.offlineHours,
          lastSyncAt: meta.last_sync_at || null,
          note:
            hasSync
              ? 'Counts from last sheet sync — live gs DB is not queried on refresh'
              : 'No sync yet — press Sync offline sheet (scheduled: 08:00, 18:00, 00:00)',
        },
      },
      sync: {
        lastSyncAt: meta.last_sync_at || null,
        weekKey: meta.week_key || null,
        customers: meta.customers ?? null,
        inserted: meta.inserted ?? null,
        updated: meta.updated ?? null,
        blocked: meta.blocked ?? null,
        cron: rt.sheetSyncCron,
      },
      whatsapp: {
        ...wa,
        ready: isReady(),
      },
      quota,
      worker: {
        ...worker,
        running: isWorkerRunning(),
      },
      queue,
      sheet: Object.fromEntries(sheet.map((r) => [r.status, r.c])),
      dailyLimitConfig: rt.dailyLimit,
      offlineHours: rt.offlineHours,
      dedupDays: rt.dedupDays,
      minResendDays: rt.minResendDays,
      // Additive SMS channel info (default mode whatsapp — WA behavior unchanged)
      sendChannelMode: String(settings.get('send_channel_mode') || 'whatsapp'),
      sms: await (async () => {
        try {
          const { getSmsQuotaStatus, getSmsCircuitState } = require('../sms/limits');
          return {
            quota: await getSmsQuotaStatus(null),
            circuit: getSmsCircuitState(),
          };
        } catch (_) {
          return null;
        }
      })(),
    });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
