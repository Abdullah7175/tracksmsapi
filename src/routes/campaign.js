'use strict';

const express = require('express');
const { z } = require('zod');
const {
  syncOfflineSheet,
  queueEligibleFromSheet,
  listSheet,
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
    data.rows = data.rows.map((r) => ({
      ...r,
      phone_masked: maskPhone(r.phone),
      phone: undefined,
    }));
    res.json(data);
  } catch (err) {
    next(err);
  }
});

router.get('/preview', async (req, res, next) => {
  try {
    const objects = await getOfflineObjects();
    const groups = groupByCustomer(objects);
    res.json({
      objectCount: objects.length,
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
