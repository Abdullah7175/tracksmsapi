'use strict';

const express = require('express');
const { queryApp } = require('../db');
const { getState, isReady } = require('../whatsapp/client');
const { getQuotaStatus } = require('../queue/limits');
const { getWorkerState, isWorkerRunning } = require('../queue/worker');
const { config } = require('../config');
const { isWithinSendingWindow, dayKey, weekKey } = require('../utils/time');

const router = express.Router();

router.get('/', async (req, res, next) => {
  try {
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

    res.json({
      ok: true,
      time: new Date().toISOString(),
      dayKey: dayKey(),
      weekKey: weekKey(),
      dryRun: config.dryRun,
      timezone: config.tz,
      sendingWindow: {
        startHour: config.sendStartHour,
        endHour: config.sendEndHour,
        openNow: isWithinSendingWindow(),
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
      dailyLimitConfig: config.dailyLimit,
      offlineHours: config.offlineHours,
      dedupDays: config.dedupDays,
      minResendDays: config.minResendDays,
    });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
