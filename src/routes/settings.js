'use strict';

const express = require('express');
const settings = require('../settings');
const { audit } = require('../db');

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

module.exports = router;
