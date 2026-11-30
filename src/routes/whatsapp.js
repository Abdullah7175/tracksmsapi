'use strict';

const express = require('express');
const { z } = require('zod');
const {
  listSessions,
  getQrDataUrl,
  getState,
  createAccount,
  setDefaultAccount,
  logoutAccount,
  reconnectAccount,
  deleteAccount,
  getSession,
  getClient,
  isReady,
} = require('../whatsapp/client');
const { normalizePhone, toWhatsAppId } = require('../utils/phone');
const { maskPhone } = require('../utils/mask');
const { audit } = require('../db');
const { appendFooter } = require('../utils/templates');

const router = express.Router();

router.get('/accounts', (req, res) => {
  res.json({ accounts: listSessions(), summary: getState() });
});

router.post('/accounts', async (req, res, next) => {
  try {
    const parsed = z
      .object({
        label: z.string().min(1).max(64).optional(),
        setDefault: z.boolean().optional(),
      })
      .safeParse(req.body || {});
    if (!parsed.success) return res.status(400).json({ error: 'validation' });
    const account = await createAccount(parsed.data);
    res.status(201).json({ ok: true, account });
  } catch (err) {
    next(err);
  }
});

router.get('/accounts/:id', (req, res) => {
  const rt = getSession(req.params.id);
  if (!rt) return res.status(404).json({ error: 'not_found' });
  res.json({
    account: require('../whatsapp/client').publicSession(rt),
    qr: rt.qrDataUrl,
  });
});

router.get('/accounts/:id/qr', (req, res) => {
  const rt = getSession(req.params.id);
  if (!rt) return res.status(404).json({ error: 'not_found' });
  if (!rt.qrDataUrl) {
    return res.status(404).json({
      error: 'no_qr',
      state: rt.state,
      hint: rt.ready ? 'Already connected' : 'Waiting for QR — click Reconnect if stuck',
    });
  }
  res.json({
    id: rt.id,
    state: rt.state,
    generatedAt: rt.lastQrAt,
    qr: rt.qrDataUrl,
  });
});

router.post('/accounts/:id/default', async (req, res, next) => {
  try {
    const account = await setDefaultAccount(req.params.id);
    res.json({ ok: true, account });
  } catch (err) {
    next(err);
  }
});

router.post('/accounts/:id/logout', async (req, res, next) => {
  try {
    const account = await logoutAccount(req.params.id);
    res.json({ ok: true, account });
  } catch (err) {
    next(err);
  }
});

router.post('/accounts/:id/reconnect', async (req, res, next) => {
  try {
    const account = await reconnectAccount(req.params.id);
    res.json({ ok: true, account });
  } catch (err) {
    next(err);
  }
});

router.delete('/accounts/:id', async (req, res, next) => {
  try {
    await deleteAccount(req.params.id);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

/** Legacy: any available QR */
router.get('/qr', (req, res) => {
  const dataUrl = getQrDataUrl(req.query.id);
  const state = getState(req.query.id);
  if (!dataUrl) {
    return res.status(404).json({ error: 'no_qr', state });
  }
  res.json({ state, qr: dataUrl });
});

/**
 * Immediate test send (bypasses campaign queue / daily limit / cooldown).
 * Use your own number first. Set live=true to actually hit WhatsApp even if Dry Run is on.
 */
router.post('/test-send', async (req, res, next) => {
  try {
    const parsed = z
      .object({
        number: z.string().min(5).max(30),
        text: z.string().min(1).max(1000).default('TrackSMS test message'),
        live: z.boolean().optional().default(false),
      })
      .safeParse(req.body || {});
    if (!parsed.success) return res.status(400).json({ error: 'validation' });

    const norm = normalizePhone(parsed.data.number);
    if (!norm.ok) return res.status(400).json({ error: norm.error });

    const text = appendFooter(parsed.data.text);
    const masked = maskPhone(norm.phone);

    if (!parsed.data.live) {
      await audit('test_send_dry', 'Test send simulated (live=false)', { phoneMasked: masked });
      return res.json({
        ok: true,
        mode: 'simulated',
        phone: masked,
        hint: 'Pass live:true to send a real WhatsApp message (even if Dry Run is enabled).',
      });
    }

    if (!isReady()) {
      return res.status(409).json({ error: 'whatsapp_not_ready', hint: 'Connect WhatsApp first' });
    }
    const wa = getClient();
    if (!wa) return res.status(409).json({ error: 'whatsapp_no_client' });

    const jid = toWhatsAppId(norm.phone);
    let numberId = null;
    try {
      numberId = await wa.getNumberId(jid);
    } catch (_) {
      numberId = null;
    }
    if (!numberId) {
      return res.status(400).json({ error: 'not_on_whatsapp', phone: masked });
    }

    const chatId = numberId._serialized || jid;
    await wa.sendMessage(chatId, text);
    await audit('test_send_live', 'Live test WhatsApp sent', { phoneMasked: masked });

    res.json({ ok: true, mode: 'live', phone: masked });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
