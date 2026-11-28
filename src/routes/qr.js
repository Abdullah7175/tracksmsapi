'use strict';

const express = require('express');
const { getQrDataUrl, getState } = require('../whatsapp/client');

const router = express.Router();

/** Legacy endpoint — prefer /api/whatsapp/accounts/:id/qr */
router.get('/', (req, res) => {
  const id = req.query.id;
  const dataUrl = getQrDataUrl(id);
  const state = getState(id);
  if (!dataUrl) {
    return res.status(404).json({
      error: 'no_qr',
      state,
      hint: 'Open portal → WhatsApp to connect an account',
    });
  }
  res.json({
    state,
    qr: dataUrl,
  });
});

module.exports = router;
