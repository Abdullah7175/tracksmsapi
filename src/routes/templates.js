'use strict';

const express = require('express');
const { z } = require('zod');
const { queryApp, audit } = require('../db');
const {
  renderTemplate,
  formatObjectsList,
  appendFooter,
  getMessageLang,
  setMessageLang,
  ensureDefaultTemplates,
} = require('../utils/templates');

const router = express.Router();

router.get('/', async (req, res, next) => {
  try {
    const channel = String(req.query.channel || 'whatsapp').toLowerCase();
    if (channel === 'sms') {
      const { ensureDefaultSmsTemplates, countSegments } = require('../sms/templates');
      await ensureDefaultSmsTemplates();
      const [rows] = await queryApp(
        `SELECT id, name, body, lang, active, weight, created_at, channel
         FROM message_templates WHERE channel = 'sms' ORDER BY id ASC`
      );
      const active = rows.filter((t) => t.active);
      return res.json({
        channel: 'sms',
        lang: 'en',
        templates: rows,
        activeCount: active.length,
        mode: active.length <= 1 ? 'single' : 'rotate',
        hint: 'SMS templates (short). Segment counter shown on preview.',
        variables: ['objects', 'since', 'company', 'support_phone'],
        segmentHelper: true,
      });
    }

    await ensureDefaultTemplates();
    const lang = await getMessageLang();
    const [rows] = await queryApp(
      `SELECT id, name, body, lang, active, weight, created_at
       FROM message_templates
       WHERE name LIKE 'ur_%' OR name LIKE 'en_%'
       ORDER BY lang ASC, id ASC`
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

    const forLang = rows.filter((t) => t.lang === lang);
    const active = forLang.filter((t) => t.active);
    const templates = rows.map((t) => ({
      ...t,
      usedCount: usageMap[t.id]?.usedCount || 0,
      lastUsedAt: usageMap[t.id]?.lastUsedAt || null,
    }));

    res.json({
      lang,
      templates,
      activeCount: active.length,
      mode: active.length <= 1 ? 'single' : 'rotate',
      hint:
        active.length <= 1
          ? `Language: ${lang === 'ur' ? 'Urdu' : 'English'} · Only one template active — every message uses it.`
          : `Language: ${lang === 'ur' ? 'Urdu' : 'English'} · ${active.length} templates rotate randomly. Use “Use only this” for a fixed message.`,
      variables: ['objects', 'object', 'name', 'since', 'count'],
    });
  } catch (err) {
    next(err);
  }
});

router.post('/lang', async (req, res, next) => {
  try {
    const parsed = z
      .object({ lang: z.enum(['ur', 'en']) })
      .safeParse(req.body || {});
    if (!parsed.success) return res.status(400).json({ error: 'validation' });
    const lang = await setMessageLang(parsed.data.lang);
    await audit('template_lang', `Switched message language to ${lang}`, {});
    res.json({ ok: true, lang, mode: 'rotate', hint: 'All 5 templates for this language are now active (rotate).' });
  } catch (err) {
    next(err);
  }
});

/** Activate all 5 for current language (rotate mode). */
router.post('/rotate-all', async (req, res, next) => {
  try {
    const lang = await getMessageLang();
    // Scope to WhatsApp templates only — never disable SMS channel templates
    await queryApp(
      `UPDATE message_templates SET active = 0 WHERE COALESCE(channel, 'whatsapp') = 'whatsapp'`
    );
    await queryApp(
      `UPDATE message_templates SET active = 1, weight = 1
       WHERE lang = ? AND name LIKE ? AND COALESCE(channel, 'whatsapp') = 'whatsapp'`,
      [lang, `${lang}_%`]
    );
    await audit('template_rotate_all', `Enabled all ${lang} templates for rotation`, {});
    res.json({ ok: true, lang, mode: 'rotate' });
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
        body: z.string().min(10).max(4000).optional(),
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

router.post('/preview', async (req, res, next) => {
  try {
    const parsed = z
      .object({
        body: z.string().min(1),
        objects: z.string().optional(),
        since: z.string().optional(),
        lang: z.enum(['ur', 'en']).optional(),
      })
      .safeParse(req.body || {});
    if (!parsed.success) return res.status(400).json({ error: 'validation' });

    const lang = parsed.data.lang || (await getMessageLang());
    const names = String(parsed.data.objects || 'B KPK (KW-3149)|Truck-02').split('|');
    const text = appendFooter(
      renderTemplate(parsed.data.body, {
        objects: formatObjectsList(names, lang),
        object: names[0],
        name: names[0],
        since: parsed.data.since || '30 Nov 2026, 10:00 am',
        count: String(names.length),
      })
    );
    res.json({ preview: text, lang });
  } catch (err) {
    next(err);
  }
});

router.post('/:id/exclusive', async (req, res, next) => {
  try {
    const id = parseInt(req.params.id, 10);
    const [found] = await queryApp(
      `SELECT id, lang, COALESCE(channel, 'whatsapp') AS channel FROM message_templates WHERE id = ?`,
      [id]
    );
    if (!found.length) return res.status(404).json({ error: 'not_found' });

    const ch = found[0].channel || 'whatsapp';
    await queryApp(
      `UPDATE message_templates SET active = 0 WHERE COALESCE(channel, 'whatsapp') = ?`,
      [ch]
    );
    await queryApp('UPDATE message_templates SET active = 1, weight = GREATEST(weight, 1) WHERE id = ?', [
      id,
    ]);
    await audit('template_exclusive', `Template #${id} set as only active`, {});
    res.json({ ok: true, mode: 'single' });
  } catch (err) {
    next(err);
  }
});

router.post('/', async (req, res, next) => {
  try {
    const parsed = z
      .object({
        name: z.string().min(1).max(64),
        body: z.string().min(10).max(4000),
        lang: z.enum(['ur', 'en']).optional().default('ur'),
        weight: z.number().int().min(1).max(100).optional().default(1),
        active: z.boolean().optional().default(true),
      })
      .safeParse(req.body || {});
    if (!parsed.success) return res.status(400).json({ error: 'validation' });

    const [ins] = await queryApp(
      'INSERT INTO message_templates (name, body, lang, active, weight) VALUES (?, ?, ?, ?, ?)',
      [
        parsed.data.name,
        parsed.data.body,
        parsed.data.lang,
        parsed.data.active ? 1 : 0,
        parsed.data.weight,
      ]
    );
    res.status(201).json({ ok: true, id: ins.insertId });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
