'use strict';

const express = require('express');
const { z } = require('zod');
const { queryApp } = require('../db');
const { config } = require('../config');
const { normalizePhone } = require('../utils/phone');
const { appendFooter } = require('../utils/templates');
const { isOptedOut, customerCooldown } = require('../campaign/offline-sheet');
const { maskPhone } = require('../utils/mask');

const router = express.Router();

const itemSchema = z.object({
  number: z.string().min(5).max(30),
  text: z.string().min(1).max(4000),
  reference: z.string().max(128).optional().nullable(),
  force: z.boolean().optional(),
  object_imeis: z.string().max(8000).optional().nullable(),
  object_names: z.string().max(8000).optional().nullable(),
});

async function enqueueOne(item) {
  const norm = normalizePhone(item.number);
  if (!norm.ok) {
    return { ok: false, error: norm.error, number: item.number };
  }

  if (await isOptedOut(norm.phone)) {
    return { ok: false, error: 'opted_out', number: maskPhone(norm.phone), phone: norm.phone };
  }

  if (!item.force) {
    const cool = await customerCooldown(norm.phone);
    if (cool.blocked) {
      return {
        ok: false,
        error: 'cooldown',
        daysSince: cool.daysSince,
        number: maskPhone(norm.phone),
        phone: norm.phone,
      };
    }

    // De-dupe identical pending
    const [dup] = await queryApp(
      `SELECT id FROM messages
       WHERE phone = ? AND status IN ('pending','sending')
         AND (reference = ? OR reference IS NULL)
       LIMIT 1`,
      [norm.phone, item.reference || null]
    );
    if (dup.length) {
      return { ok: true, deduped: true, id: dup[0].id, phone: norm.phone };
    }
  }

  const text = appendFooter(item.text);
  const [ins] = await queryApp(
    `INSERT INTO messages
      (phone, text, reference, object_imeis, object_names, status, force_send, dry_run, dedup_key)
     VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?)`,
    [
      norm.phone,
      text,
      item.reference || null,
      item.object_imeis || null,
      item.object_names || null,
      item.force ? 1 : 0,
      require('../settings').runtime().dryRun ? 1 : 0,
      `cust:${norm.phone}`,
    ]
  );

  return { ok: true, id: ins.insertId, phone: norm.phone };
}

router.post('/', async (req, res, next) => {
  try {
    const body = req.body;
    const items = Array.isArray(body) ? body : Array.isArray(body?.messages) ? body.messages : [body];

    if (!items.length) return res.status(400).json({ error: 'empty' });
    if (items.length > 1000) return res.status(400).json({ error: 'max_1000_per_call' });

    const accepted = [];
    const rejected = [];

    for (const raw of items) {
      const parsed = itemSchema.safeParse(raw);
      if (!parsed.success) {
        rejected.push({ item: raw, error: 'validation', details: parsed.error.flatten() });
        continue;
      }
      const result = await enqueueOne(parsed.data);
      if (result.ok) accepted.push(result);
      else rejected.push(result);
    }

    res.status(202).json({
      accepted: accepted.length,
      rejected: rejected.length,
      results: { accepted, rejected },
    });
  } catch (err) {
    next(err);
  }
});

router.get('/', async (req, res, next) => {
  try {
    const status = req.query.status ? String(req.query.status) : null;
    const channel = req.query.channel ? String(req.query.channel) : null;
    const limit = Math.min(parseInt(req.query.limit || '50', 10), 500);
    const offset = Math.max(parseInt(req.query.offset || '0', 10), 0);

    const params = [];
    let where = '1=1';
    if (status) {
      where += ' AND status = ?';
      params.push(status);
    }
    if (channel === 'whatsapp' || channel === 'sms') {
      where += ' AND channel = ?';
      params.push(channel);
    } else if (channel === 'fallback') {
      where += ' AND fallback_from IS NOT NULL AND fallback_from <> ""';
    }
    const [[{ total }]] = await queryApp(
      `SELECT COUNT(*) AS total FROM messages WHERE ${where}`,
      params
    );
    const [rows] = await queryApp(
      `SELECT id, phone, reference, status, attempts, error_reason, dry_run,
              object_names, campaign_week, sent_at, created_at, updated_at,
              channel, fallback_from, sms_gateway_id, provider_message_id, channel_error
       FROM messages WHERE ${where}
       ORDER BY id DESC LIMIT ? OFFSET ?`,
      [...params, limit, offset]
    );

    res.json({
      total,
      limit,
      offset,
      // Admin portal: full phone numbers
      rows: rows.map((r) => ({ ...r, phone_masked: maskPhone(r.phone) })),
    });
  } catch (err) {
    next(err);
  }
});

router.get('/:id', async (req, res, next) => {
  try {
    const id = parseInt(req.params.id, 10);
    const [rows] = await queryApp('SELECT * FROM messages WHERE id = ?', [id]);
    if (!rows.length) return res.status(404).json({ error: 'not_found' });
    const row = rows[0];
    row.phone_masked = maskPhone(row.phone);
    res.json(row);
  } catch (err) {
    next(err);
  }
});

router.post('/:id/cancel', async (req, res, next) => {
  try {
    const id = parseInt(req.params.id, 10);
    const [r] = await queryApp(
      `UPDATE messages SET status = 'cancelled'
       WHERE id = ? AND status IN ('pending')`,
      [id]
    );
    if (r.affectedRows === 0) return res.status(409).json({ error: 'not_cancellable' });
    res.json({ ok: true, id });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
