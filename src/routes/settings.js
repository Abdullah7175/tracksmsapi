'use strict';

const express = require('express');
const settings = require('../settings');
const { audit } = require('../db');
const { clearSyncedCampaignData } = require('../campaign/offline-sheet');

const router = express.Router();

router.get('/', async (req, res, next) => {
  try {
    res.json({
      settings: settings.getAll(),
      runtime: settings.runtime(),
    });
  } catch (err) {
    next(err);
  }
});

router.put('/', async (req, res, next) => {
  try {
    const body = req.body?.settings || req.body || {};
    const applied = await settings.setMany(body);
    await audit('settings_update', `Updated ${applied.length} settings`, {
      meta: { keys: applied.map((a) => a.key) },
    });
    res.json({ ok: true, applied, settings: settings.getAll() });
  } catch (err) {
    next(err);
  }
});

router.get('/presets', async (req, res, next) => {
  try {
    res.json({ presets: settings.listPresets() });
  } catch (err) {
    next(err);
  }
});

router.post('/presets/:id', async (req, res, next) => {
  try {
    const result = await settings.applyPreset(req.params.id);
    await audit('settings_preset', `Applied preset ${result.id}`, {
      meta: { id: result.id, keys: result.applied.map((a) => a.key) },
    });
    res.json({ ok: true, ...result, settings: settings.getAll() });
  } catch (err) {
    next(err);
  }
});

/**
 * Flash synced offline snapshot + unfinished queue.
 * Keeps sent SMS logs and all portal config / templates / WA / users.
 * Body: { confirm: "RESET" }
 */
router.post('/clear-synced-data', async (req, res, next) => {
  try {
    const confirm = String(req.body?.confirm || '').trim().toUpperCase();
    if (confirm !== 'RESET') {
      res.status(400).json({
        error: 'Type confirm: "RESET" to flash synced campaign data',
      });
      return;
    }
    const result = await clearSyncedCampaignData({ reason: 'portal_settings' });
    res.json(result);
  } catch (err) {
    next(err);
  }
});

module.exports = router;
