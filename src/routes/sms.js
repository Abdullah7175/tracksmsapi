'use strict';

const express = require('express');
const { z } = require('zod');
const {
  listGateways,
  getGateway,
  upsertGateway,
  deleteGateway,
  checkDeviceHealth,
  ensureGatewaysTable,
} = require('../sms/gateway-pool');
const { createClient } = require('../sms/gateway-client');
const { getSmsQuotaStatus, getSmsCircuitState, setSmsPaused, smsCounterKey } = require('../sms/limits');
const { getSmsCount } = require('../sms/limits');
const { dayKey } = require('../utils/time');
const { sendVia } = require('../senders');
const { toSmsE164 } = require('../sms/phone-format');
const { normalizePhone } = require('../utils/phone');
const { maskPhone } = require('../utils/mask');
const { queryApp, audit } = require('../db');
const settings = require('../settings');
const { countSegments, ensureDefaultSmsTemplates } = require('../sms/templates');
const logger = require('../utils/logger');

const router = express.Router();

router.get('/gateways', async (req, res, next) => {
  try {
    await ensureGatewaysTable();
    const rows = await listGateways();
    const today = dayKey();
    const enriched = [];
    for (const g of rows) {
      const { sent } = await getSmsCount(smsCounterKey(today, g.id));
      enriched.push({
        ...g,
        password: g.password ? '********' : '',
        sentToday: sent,
        remainingToday: Math.max(0, (g.daily_limit || 300) - sent),
      });
    }
    const global = await getSmsQuotaStatus(null);
    res.json({
      gateways: enriched,
      globalQuota: global,
      circuit: getSmsCircuitState(),
    });
  } catch (err) {
    next(err);
  }
});

router.post('/gateways', async (req, res, next) => {
  try {
    const parsed = z
      .object({
        name: z.string().min(1).max(64),
        base_url: z.string().url(),
        username: z.string().optional(),
        password: z.string().optional(),
        sim_slot: z.number().int().min(1).nullable().optional(),
        enabled: z.boolean().optional(),
        daily_limit: z.number().int().min(1).max(5000).optional(),
        priority: z.number().int().optional(),
        payload_format: z.enum(['textMessage', 'legacy', 'message']).optional(),
        send_path: z.string().optional(),
        health_path: z.string().optional(),
        timeout_ms: z.number().int().min(3000).max(60000).optional(),
      })
      .safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'invalid_body', details: parsed.error.flatten() });
    }
    const row = await upsertGateway(parsed.data);
    await audit('sms_gateway_create', `Created gateway ${row.name}`, {
      meta: { id: row.id },
    });
    res.json({ ok: true, gateway: { ...row, password: row.password ? '********' : '' } });
  } catch (err) {
    next(err);
  }
});

router.put('/gateways/:id', async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    const existing = await getGateway(id);
    if (!existing) return res.status(404).json({ error: 'not_found' });
    const body = { ...req.body, id };
    if (body.password === '********' || body.password === '') {
      body.password = existing.password;
    }
    const row = await upsertGateway(body);
    res.json({ ok: true, gateway: { ...row, password: row.password ? '********' : '' } });
  } catch (err) {
    next(err);
  }
});

router.delete('/gateways/:id', async (req, res, next) => {
  try {
    const n = await deleteGateway(Number(req.params.id));
    res.json({ ok: true, deleted: n });
  } catch (err) {
    next(err);
  }
});

router.post('/gateways/:id/test', async (req, res, next) => {
  try {
    const device = await getGateway(Number(req.params.id));
    if (!device) return res.status(404).json({ error: 'not_found' });
    const h = await checkDeviceHealth(device, { force: true });
    res.json({ ok: h.ok, health: h });
  } catch (err) {
    next(err);
  }
});

router.post('/gateways/:id/test-sms', async (req, res, next) => {
  try {
    const device = await getGateway(Number(req.params.id));
    if (!device) return res.status(404).json({ error: 'not_found' });
    const raw = String(req.body?.phone || '').trim();
    const norm = normalizePhone(raw);
    if (!norm.ok) return res.status(400).json({ error: 'invalid_phone' });
    const e164 = toSmsE164(norm.phone);
    const text = String(req.body?.text || 'TrackSMS test SMS').slice(0, 160);
    const dryRun = Boolean(req.body?.dryRun) || Boolean(settings.runtime().dryRun);

    if (dryRun) {
      return res.json({
        ok: true,
        dryRun: true,
        phone: maskPhone(norm.phone),
        note: 'Dry-run — gateway not called',
      });
    }

    const client = createClient(device);
    const result = await client.sendSms({ phoneE164: e164, text });
    await audit('sms_test_send', `Test SMS via gateway ${device.id}`, {
      phoneMasked: maskPhone(norm.phone),
      meta: { ok: result.ok, gatewayId: device.id },
    });
    res.json({ ok: result.ok, result: { ...result, phone: maskPhone(norm.phone) } });
  } catch (err) {
    next(err);
  }
});

router.get('/status', async (req, res, next) => {
  try {
    const mode = String(settings.get('send_channel_mode') || 'whatsapp');
    const global = await getSmsQuotaStatus(null);
    res.json({
      mode,
      smsQuota: global,
      circuit: getSmsCircuitState(),
      dryRun: settings.runtime().dryRun,
    });
  } catch (err) {
    next(err);
  }
});

router.post('/circuit/reset', async (req, res, next) => {
  try {
    setSmsPaused(false, null);
    res.json({ ok: true, circuit: getSmsCircuitState() });
  } catch (err) {
    next(err);
  }
});

router.post('/preview-segments', async (req, res, next) => {
  try {
    const text = String(req.body?.text || '');
    res.json(countSegments(text));
  } catch (err) {
    next(err);
  }
});

/** Optional delivery webhook from Android gateway */
router.post('/webhook', async (req, res, next) => {
  try {
    if (!settings.get('sms_status_tracking')) {
      return res.status(404).json({ error: 'sms_status_tracking_off' });
    }
    const secret = String(settings.get('sms_webhook_secret') || '');
    const hdr = String(req.get('X-SMS-Webhook-Secret') || '');
    if (!secret || hdr !== secret) {
      return res.status(401).json({ error: 'unauthorized' });
    }
    const providerId = String(req.body?.id || req.body?.messageId || req.body?.provider_message_id || '');
    const state = String(req.body?.state || req.body?.status || '').toLowerCase();
    if (!providerId) return res.status(400).json({ error: 'missing_id' });

    if (state.includes('fail') || state === 'failed') {
      await queryApp(
        `UPDATE messages SET status = 'failed', channel_error = ?, error_reason = 'sms_delivery_failed'
         WHERE provider_message_id = ? AND channel = 'sms' AND status = 'sent'`,
        [String(req.body?.reason || state).slice(0, 255), providerId]
      );
    } else if (state.includes('deliver') || state === 'delivered') {
      await queryApp(
        `UPDATE messages SET channel_error = 'delivered'
         WHERE provider_message_id = ? AND channel = 'sms'`,
        [providerId]
      );
    }
    logger.info({ providerId, state }, 'sms webhook');
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

router.post('/ensure-templates', async (req, res, next) => {
  try {
    await ensureDefaultSmsTemplates();
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
