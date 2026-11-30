'use strict';

const express = require('express');
const { z } = require('zod');
const {
  syncOfflineSheet,
  queueEligibleFromSheet,
  manualSendToCustomer,
  listSheet,
  listSyncObjects,
  weekKey,
} = require('../campaign/offline-sheet');
const { getOfflineObjects, groupByCustomer } = require('../adapters/gps-source');
const { maskPhone } = require('../utils/mask');

const router = express.Router();

router.post('/sync', async (req, res, next) => {
  try {
    const result = await syncOfflineSheet({
      weekKey: req.body?.weekKey || weekKey(),
      hours: req.body?.hours,
    });
    res.json(result);
  } catch (err) {
    next(err);
  }
});

/** Manual admin send / preview for one customer (bypasses already-sent). */
router.post('/manual-send', async (req, res, next) => {
  try {
    const parsed = z
      .object({
        sheetId: z.number().int().positive().optional(),
        phone: z.string().min(5).max(30).optional(),
        objectNames: z.string().optional(),
        live: z.boolean().optional().default(false),
      })
      .safeParse(req.body || {});
    if (!parsed.success) return res.status(400).json({ error: 'validation' });
    if (!parsed.data.sheetId && !parsed.data.phone) {
      return res.status(400).json({ error: 'sheetId_or_phone_required' });
    }
    const result = await manualSendToCustomer(parsed.data);
    res.json(result);
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  }
});

router.post('/queue', async (req, res, next) => {
  try {
    const parsed = z
      .object({
        weekKey: z.string().optional(),
        limit: z.number().int().min(1).max(2000).optional(),
        force: z.boolean().optional(),
      })
      .safeParse(req.body || {});
    if (!parsed.success) return res.status(400).json({ error: 'validation' });
    const result = await queueEligibleFromSheet(parsed.data);
    res.json(result);
  } catch (err) {
    next(err);
  }
});

router.get('/sheet', async (req, res, next) => {
  try {
    const wk = req.query.week || weekKey();
    const limit = Math.min(parseInt(req.query.limit || '100', 10), 500);
    const offset = Math.max(parseInt(req.query.offset || '0', 10), 0);
    const status = req.query.status || undefined;
    const data = await listSheet(wk, { limit, offset, status });
    // Admin portal: return full phone numbers (not masked)
    data.rows = data.rows.map((r) => ({
      ...r,
      phone: r.phone,
      phone_masked: maskPhone(r.phone),
    }));
    res.json(data);
  } catch (err) {
    next(err);
  }
});

/**
 * Object-level offline list from app DB snapshot (after sync).
 * filter=ready|invalid|no_phone|skipped|all
 */
router.get('/objects', async (req, res, next) => {
  try {
    const wk = req.query.week || weekKey();
    const limit = Math.min(parseInt(req.query.limit || '200', 10), 1000);
    const offset = Math.max(parseInt(req.query.offset || '0', 10), 0);
    const filter = String(req.query.filter || 'ready');
    const data = await listSyncObjects(wk, { limit, offset, filter });
    // Admin portal: full phones + raw Transport model for correction
    data.rows = data.rows.map((r) => ({
      ...r,
      phone: r.phone || null,
      phone_masked: r.phone ? maskPhone(r.phone) : null,
    }));
    data.source = 'app_db_snapshot';
    data.hint =
      data.total === 0
        ? 'Object snapshot empty — press Sync now to load IMEI rows into app DB.'
        : 'From last Sync — not live gs. Fix Transport model in GPS, then Sync again.';
    res.json(data);
  } catch (err) {
    next(err);
  }
});

router.get('/preview', async (req, res, next) => {
  try {
    // Default: use cached offline_sheet (no live gs hit).
    // Pass ?live=1 only when you intentionally want a heavy live GPS query.
    if (String(req.query.live || '') !== '1') {
      const data = await listSheet(weekKey(), { limit: 20, offset: 0 });
      return res.json({
        source: 'cached_sheet',
        weekKey: data.weekKey,
        total: data.total,
        sample: data.rows.slice(0, 20).map((r) => ({
          phone: maskPhone(r.phone),
          objectCount: r.object_count,
          names: String(r.object_names || '').split('|').slice(0, 5),
          oldestOfflineAt: r.oldest_offline_at,
          status: r.status,
        })),
        hint: 'Cached from last sync. Use ?live=1 only for a live gs DB scan.',
      });
    }

    const { ready, stats } = await getOfflineObjects();
    const groups = groupByCustomer(ready);
    res.json({
      source: 'live_gps',
      objectCount: ready.length,
      stats,
      customerCount: groups.length,
      sample: groups.slice(0, 20).map((g) => ({
        phone: maskPhone(g.phone),
        objectCount: g.objects.length,
        names: g.names.slice(0, 5),
        oldestOfflineAt: g.oldestOfflineAt,
      })),
    });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
