'use strict';

const express = require('express');
const { z } = require('zod');
const { queryApp, audit } = require('../db');
const { normalizePhone } = require('../utils/phone');
const { maskPhone } = require('../utils/mask');

const router = express.Router();

router.get('/', async (req, res, next) => {
  try {
    const limit = Math.min(parseInt(req.query.limit || '100', 10), 500);
    const offset = Math.max(parseInt(req.query.offset || '0', 10), 0);
    const [[{ total }]] = await queryApp('SELECT COUNT(*) AS total FROM opt_outs');
    const [rows] = await queryApp(
      'SELECT id, phone, reason, source, created_at FROM opt_outs ORDER BY id DESC LIMIT ? OFFSET ?',
      [limit, offset]
    );
    res.json({
      total,
      rows: rows.map((r) => ({ ...r, phone: maskPhone(r.phone), phone_full: r.phone })),
    });
  } catch (err) {
    next(err);
  }
});

router.post('/', async (req, res, next) => {
  try {
    const parsed = z
      .object({
        number: z.string().min(5),
        reason: z.string().max(64).optional(),
      })
      .safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'validation' });

    const norm = normalizePhone(parsed.data.number);
    if (!norm.ok) return res.status(400).json({ error: norm.error });

    await queryApp(
      `INSERT INTO opt_outs (phone, reason, source)
       VALUES (?, ?, 'manual')
       ON DUPLICATE KEY UPDATE reason = VALUES(reason)`,
      [norm.phone, parsed.data.reason || 'manual']
    );
    await audit('opt_out_manual', 'manual opt-out', { phoneMasked: maskPhone(norm.phone) });
    res.status(201).json({ ok: true, phone: maskPhone(norm.phone) });
  } catch (err) {
    next(err);
  }
});

router.delete('/:number', async (req, res, next) => {
  try {
    const norm = normalizePhone(req.params.number);
    if (!norm.ok) return res.status(400).json({ error: norm.error });
    const [r] = await queryApp('DELETE FROM opt_outs WHERE phone = ?', [norm.phone]);
    res.json({ ok: true, deleted: r.affectedRows });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
