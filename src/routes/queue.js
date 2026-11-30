'use strict';

const express = require('express');
const { z } = require('zod');
const { queryApp } = require('../db');
const { setPaused, getWorkerState } = require('../queue/worker');
const { getQuotaStatus } = require('../queue/limits');

const router = express.Router();

router.post('/pause', async (req, res, next) => {
  try {
    const reason = String(req.body?.reason || 'manual_pause').slice(0, 200);
    await setPaused(true, reason);
    res.json({ ok: true, paused: true, reason });
  } catch (err) {
    next(err);
  }
});

router.post('/resume', async (req, res, next) => {
  try {
    const settings = require('../settings');
    // If LIVE, strip dry_run from pending so real WhatsApp sends happen
    let clearedDryRun = 0;
    if (!settings.runtime().dryRun) {
      const [r] = await queryApp(
        `UPDATE messages SET dry_run = 0 WHERE status IN ('pending','sending') AND dry_run = 1`
      );
      clearedDryRun = r.affectedRows || 0;
    }
    await setPaused(false, null);
    // reset circuit breaker failures on manual resume
    await queryApp('UPDATE worker_state SET consecutive_failures = 0 WHERE id = 1');
    res.json({ ok: true, paused: false, clearedDryRun });
  } catch (err) {
    next(err);
  }
});

/** Clear dry_run on pending without starting the worker. */
router.post('/prepare-live', async (req, res, next) => {
  try {
    const [r] = await queryApp(
      `UPDATE messages SET dry_run = 0 WHERE status IN ('pending','sending') AND dry_run = 1`
    );
    res.json({ ok: true, clearedDryRun: r.affectedRows || 0 });
  } catch (err) {
    next(err);
  }
});

router.post('/clear-pending', async (req, res, next) => {
  try {
    const parsed = z
      .object({ confirm: z.literal(true) })
      .safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'confirm_required', hint: '{ "confirm": true }' });
    }
    const [r] = await queryApp(
      `UPDATE messages SET status = 'cancelled'
       WHERE status = 'pending'`
    );
    res.json({ ok: true, cancelled: r.affectedRows });
  } catch (err) {
    next(err);
  }
});

router.get('/stats', async (req, res, next) => {
  try {
    const [counts] = await queryApp(
      `SELECT status, COUNT(*) AS c FROM messages GROUP BY status`
    );
    const map = Object.fromEntries(counts.map((r) => [r.status, r.c]));
    const worker = await getWorkerState();
    const quota = await getQuotaStatus();
    res.json({ queue: map, worker, quota });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
