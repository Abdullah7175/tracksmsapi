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

/**
 * Live diagnostic for one IMEI/phone/plate — why it is/isn't in offline sync.
 * Hits gs DB once (admin debug only).
 */
router.get('/debug-object', async (req, res, next) => {
  try {
    const { queryGps } = require('../db');
    const settings = require('../settings');
    const { config } = require('../config');
    const { normalizePhone } = require('../utils/phone');
    const hours = settings.get('offline_hours') ?? config.offlineHours;
    const seconds = Math.max(1, Math.floor(hours * 3600));
    const q = String(req.query.imei || req.query.q || '').trim();
    if (!q) return res.status(400).json({ error: 'imei_or_q_required' });

    const [rows] = await queryGps(
      `SELECT
         o.imei, o.name, o.plate_number, o.model, o.vin, o.device, o.sim_number,
         o.active, o.dt_server, o.object_expire, o.object_expire_dt,
         TIMESTAMPDIFF(SECOND, o.dt_server, UTC_TIMESTAMP()) AS offline_seconds,
         UTC_TIMESTAMP() AS db_utc_now,
         DATE_SUB(UTC_TIMESTAMP(), INTERVAL ? SECOND) AS offline_cutoff
       FROM gs_objects o
       WHERE o.imei = ?
          OR o.plate_number LIKE ?
          OR o.name LIKE ?
          OR o.model LIKE ?
          OR o.sim_number LIKE ?
       LIMIT 20`,
      [seconds, q, `%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`]
    );

    const analyzed = rows.map((r) => {
      const activeOk = String(r.active).toLowerCase() === 'true';
      const offlineOk =
        r.dt_server == null ||
        String(r.dt_server).startsWith('0000-00-00') ||
        Number(r.offline_seconds) >= seconds;
      const modelNorm = normalizePhone(r.model);
      const reasons = [];
      if (!activeOk) reasons.push(`active_is_${JSON.stringify(r.active)}_need_true`);
      if (!offlineOk) {
        reasons.push(
          `not_offline_yet: last_seen_age_h=${r.offline_seconds != null ? (r.offline_seconds / 3600).toFixed(1) : 'null'} need_>=${hours}`
        );
      }
      if (!modelNorm.ok) reasons.push(`model_phone_${modelNorm.error || 'invalid'}: ${JSON.stringify(r.model)}`);
      if (activeOk && offlineOk && modelNorm.ok) reasons.push('SHOULD_BE_IN_SMS_READY_LIST — press Sync now');
      else if (activeOk && offlineOk && !modelNorm.ok) reasons.push('would_be_in_all_offline_or_skipped — fix Transport model');
      return {
        imei: r.imei,
        name: r.name,
        plate: r.plate_number,
        active: r.active,
        model: r.model,
        vin: r.vin,
        sim_number: r.sim_number,
        dt_server: r.dt_server,
        offline_hours: r.offline_seconds != null ? Math.round((r.offline_seconds / 3600) * 10) / 10 : null,
        offline_cutoff: r.offline_cutoff,
        db_utc_now: r.db_utc_now,
        phone_normalized: modelNorm.ok ? modelNorm.phone : null,
        verdict: reasons,
      };
    });

    // Also check app snapshot
    const { queryApp } = require('../db');
    const { weekKey } = require('../campaign/offline-sheet');
    const wk = weekKey();
    const imeis = analyzed.map((a) => a.imei);
    let snapshot = [];
    if (imeis.length) {
      const [snap] = await queryApp(
        `SELECT imei, name, phone_raw, phone, phone_status, dt_server, skip_reason
         FROM offline_sync_objects
         WHERE week_key = ? AND imei IN (${imeis.map(() => '?').join(',')})`,
        [wk, ...imeis]
      );
      snapshot = snap;
    }

    res.json({
      query: q,
      offlineHoursRule: hours,
      live_gs: analyzed,
      app_snapshot: snapshot,
      hint:
        analyzed.length === 0
          ? 'No row in gs_objects for this search'
          : 'See verdict[] on each live_gs row. If SHOULD_BE… then Sync now. Online objects (age < 48h) are excluded on purpose.',
    });
  } catch (err) {
    next(err);
  }
});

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
    const q = String(req.query.q || '').trim();
    const data = await listSheet(wk, { limit, offset, status, q });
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
    const q = String(req.query.q || '').trim();
    const data = await listSyncObjects(wk, { limit, offset, filter, q });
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
