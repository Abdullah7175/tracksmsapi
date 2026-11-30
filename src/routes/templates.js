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

    const [usage] = await queryApp(
      `SELECT template_id, COUNT(*) AS used_count, MAX(created_at) AS last_used_at
       FROM messages
       WHERE template_id IS NOT NULL
       GROUP BY template_id`
    );
    const usageMap = Object.fromEntries(
      usage.map((u) => [u.template_id, { usedCount: u.used_count, lastUsedAt: u.last_used_at }])
    );

    const active = rows.filter((t) => t.active);
    const templates = rows.map((t) => ({
      ...t,
      usedCount: usageMap[t.id]?.usedCount || 0,
      lastUsedAt: usageMap[t.id]?.lastUsedAt || null,
    }));

    res.json({
      templates,
      activeCount: active.length,
      mode:
        active.length <= 1
          ? 'single'
          : 'rotate',
      hint:
        active.length <= 1
          ? 'Only one template is Active — every queued message uses that template.'
          : `${active.length} templates are Active with equal/weighted chance. Queue picks one at random. Click “Use only this” to lock a single template.`,
      variables: ['objects', 'object', 'name', 'since', 'count'],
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

/** Activate only this template; deactivate all others. */
router.post('/:id/exclusive', async (req, res, next) => {
  try {
    const id = parseInt(req.params.id, 10);
    const [found] = await queryApp('SELECT id FROM message_templates WHERE id = ?', [id]);
    if (!found.length) return res.status(404).json({ error: 'not_found' });

    await queryApp('UPDATE message_templates SET active = 0 WHERE id <> ?', [id]);
    await queryApp('UPDATE message_templates SET active = 1, weight = GREATEST(weight, 1) WHERE id = ?', [
      id,
    ]);
    await audit('template_exclusive', `Template #${id} set as only active`, {});
    const [rows] = await queryApp(
      'SELECT id, name, body, active, weight FROM message_templates ORDER BY id ASC'
    );
    res.json({ ok: true, templates: rows });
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
