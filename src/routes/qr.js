'use strict';

const express = require('express');
const { getQrDataUrl, getState } = require('../whatsapp/client');

const router = express.Router();

router.get('/', (req, res) => {
  const dataUrl = getQrDataUrl();
  const state = getState();
  if (!dataUrl) {
    return res.status(404).json({
      error: 'no_qr',
      state: state.state,
      hint: state.ready
        ? 'Already connected — QR not needed'
        : 'QR not available yet; wait for qr event or check logs',
    });
  }
  res.json({
    state: state.state,
    generatedAt: state.lastQrAt,
    qr: dataUrl,
  });
});

module.exports = router;
