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
} = require('../whatsapp/client');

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

module.exports = router;
