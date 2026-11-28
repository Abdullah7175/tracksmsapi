'use strict';

const express = require('express');
const { queryApp, queryGps } = require('../db');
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

    const [sheet] = await queryApp(
      `SELECT status, COUNT(*) AS c FROM offline_sheet WHERE week_key = ? GROUP BY status`,
      [weekKey()]
    );

    const appDb = await checkDb(() => queryApp('SELECT 1 AS ok'));

    let gpsObjects = null;
    let gpsOfflineApprox = null;
    const gpsDb = await checkDb(async () => {
      const [[{ c }]] = await queryGps('SELECT COUNT(*) AS c FROM gs_objects');
      gpsObjects = c;
      const [[{ offline }]] = await queryGps(
        `SELECT COUNT(*) AS offline FROM gs_objects o
         WHERE o.active = 'true'
           AND (
             o.dt_server IS NULL
             OR CAST(o.dt_server AS CHAR) = '0000-00-00 00:00:00'
             OR o.dt_server < DATE_SUB(UTC_TIMESTAMP(), INTERVAL ? SECOND)
           )`,
        [Math.floor(rt.offlineHours * 3600)]
      );
      gpsOfflineApprox = offline;
    });

    res.json({
      ok: true,
      time: new Date().toISOString(),
      dayKey: dayKey(),
      weekKey: weekKey(),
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
          ...gpsDb,
          host: config.gpsDb.host,
          name: config.gpsDb.database,
          objects: gpsObjects,
          offlineApprox: gpsOfflineApprox,
          offlineHours: rt.offlineHours,
        },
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
    });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
