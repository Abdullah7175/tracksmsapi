'use strict';

const express = require('express');
const { z } = require('zod');
const { queryApp, audit } = require('../db');
const { renderTemplate, formatObjectsList, appendFooter } = require('../utils/templates');

const router = express.Router();

router.get('/', async (req, res, next) => {
  try {
    const [rows] = await queryApp(
      'SELECT id, name, body, active, weight, created_at FROM message_templates ORDER BY id ASC'
    );
    res.json({
      templates: rows,
      variables: ['objects', 'object', 'name', 'since', 'count'],
      hint: 'One active template is picked at random (by weight) when queueing campaign messages. Opt-out footer is appended automatically.',
    });
  } catch (err) {
    next(err);
  }
});

router.put('/:id', async (req, res, next) => {
  try {
    const id = parseInt(req.params.id, 10);
    const parsed = z
      .object({
        name: z.string().min(1).max(64).optional(),
        body: z.string().min(10).max(2000).optional(),
        active: z.boolean().optional(),
        weight: z.number().int().min(1).max(100).optional(),
      })
      .safeParse(req.body || {});
    if (!parsed.success) return res.status(400).json({ error: 'validation' });

    const fields = [];
    const params = [];
    for (const key of ['name', 'body', 'weight']) {
      if (parsed.data[key] !== undefined) {
        fields.push(`${key} = ?`);
        params.push(parsed.data[key]);
      }
    }
    if (parsed.data.active !== undefined) {
      fields.push('active = ?');
      params.push(parsed.data.active ? 1 : 0);
    }
    if (!fields.length) return res.status(400).json({ error: 'nothing_to_update' });
    params.push(id);

    const [r] = await queryApp(
      `UPDATE message_templates SET ${fields.join(', ')} WHERE id = ?`,
      params
    );
    if (!r.affectedRows) return res.status(404).json({ error: 'not_found' });
    await audit('template_update', `Updated template #${id}`, { meta: parsed.data });
    const [rows] = await queryApp('SELECT * FROM message_templates WHERE id = ?', [id]);
    res.json({ ok: true, template: rows[0] });
  } catch (err) {
    next(err);
  }
});

router.post('/', async (req, res, next) => {
  try {
    const parsed = z
      .object({
        name: z.string().min(1).max(64),
        body: z.string().min(10).max(2000),
        weight: z.number().int().min(1).max(100).optional().default(1),
        active: z.boolean().optional().default(true),
      })
      .safeParse(req.body || {});
    if (!parsed.success) return res.status(400).json({ error: 'validation' });

    const [ins] = await queryApp(
      'INSERT INTO message_templates (name, body, active, weight) VALUES (?, ?, ?, ?)',
      [
        parsed.data.name,
        parsed.data.body,
        parsed.data.active ? 1 : 0,
        parsed.data.weight,
      ]
    );
    res.status(201).json({ ok: true, id: ins.insertId });
  } catch (err) {
    next(err);
  }
});

router.post('/preview', async (req, res, next) => {
  try {
    const parsed = z
      .object({
        body: z.string().min(1),
        objects: z.string().optional(),
        since: z.string().optional(),
      })
      .safeParse(req.body || {});
    if (!parsed.success) return res.status(400).json({ error: 'validation' });

    const names = String(parsed.data.objects || 'B KPK (KW-3149)|Truck-02').split('|');
    const text = appendFooter(
      renderTemplate(parsed.data.body, {
        objects: formatObjectsList(names),
        object: names[0],
        name: names[0],
        since: parsed.data.since || '30 Nov 2026, 10:00 am',
        count: String(names.length),
      })
    );
    res.json({ preview: text });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
