'use strict';

const path = require('path');
const fs = require('fs');
const qrcodeTerminal = require('qrcode');
const { Client, LocalAuth } = require('whatsapp-web.js');
const { config } = require('../config');
const { queryApp, audit } = require('../db');
const logger = require('../utils/logger');
const { maskPhone } = require('../utils/mask');

let client = null;
let state = 'starting';
let lastQrDataUrl = null;
let lastQrAt = null;
let ready = false;
const listeners = {
  onReady: [],
  onDisconnected: [],
};

function getState() {
  return {
    state,
    ready,
    lastQrAt,
    hasQr: Boolean(lastQrDataUrl),
  };
}

function getQrDataUrl() {
  return lastQrDataUrl;
}

function onReady(fn) {
  listeners.onReady.push(fn);
}

function onDisconnected(fn) {
  listeners.onDisconnected.push(fn);
}

async function setDbState(next, extra = {}) {
  state = next;
  ready = next === 'ready';
  try {
    await queryApp(
      `UPDATE wa_sessions
       SET state = ?, last_qr_at = COALESCE(?, last_qr_at), ready_at = COALESCE(?, ready_at),
           last_error = COALESCE(?, last_error), updated_at = NOW()
       WHERE id = 1`,
      [
        next,
        extra.lastQrAt || null,
        extra.readyAt || null,
        extra.error || null,
      ]
    );
  } catch (err) {
    logger.warn({ err: err.message }, 'wa_sessions update failed');
  }
}

async function initWhatsApp() {
  if (client) return client;

  const sessionPath = path.resolve(config.waSessionPath);
  fs.mkdirSync(sessionPath, { recursive: true });

  const puppeteerArgs = ['--disable-setuid-sandbox', '--disable-dev-shm-usage'];
  if (config.puppeteerNoSandbox) puppeteerArgs.unshift('--no-sandbox');

  client = new Client({
    authStrategy: new LocalAuth({ dataPath: sessionPath }),
    puppeteer: {
      headless: true,
      args: puppeteerArgs,
    },
  });

  client.on('qr', async (qr) => {
    lastQrAt = new Date();
    try {
      lastQrDataUrl = await qrcodeTerminal.toDataURL(qr);
      // Also print ASCII QR in terminal for local scan
      const term = await qrcodeTerminal.toString(qr, { type: 'terminal', small: true });
      console.log('\n=== Scan this WhatsApp QR ===\n');
      console.log(term);
      console.log('Or open GET /api/qr (X-API-Key) for PNG data URL.\n');
    } catch (err) {
      logger.error({ err: err.message }, 'QR encode failed');
    }
    await setDbState('qr', { lastQrAt });
    await audit('wa_qr', 'QR code generated — scan to link WhatsApp Business number');
  });

  client.on('authenticated', async () => {
    lastQrDataUrl = null;
    await setDbState('authenticated');
    await audit('wa_authenticated', 'WhatsApp authenticated');
    logger.info('WhatsApp authenticated');
  });

  client.on('ready', async () => {
    lastQrDataUrl = null;
    await setDbState('ready', { readyAt: new Date() });
    await audit('wa_ready', 'WhatsApp client ready');
    logger.info('WhatsApp ready');
    for (const fn of listeners.onReady) {
      try {
        fn();
      } catch (_) {
        /* ignore */
      }
    }
  });

  client.on('auth_failure', async (msg) => {
    ready = false;
    await setDbState('auth_failure', { error: String(msg) });
    await audit('wa_auth_failure', String(msg), { level: 'error' });
    logger.error({ msg }, 'WhatsApp auth_failure');
    for (const fn of listeners.onDisconnected) {
      try {
        fn('auth_failure');
      } catch (_) {
        /* ignore */
      }
    }
  });

  client.on('disconnected', async (reason) => {
    ready = false;
    lastQrDataUrl = null;
    await setDbState('disconnected', { error: String(reason) });
    await audit('wa_disconnected', String(reason), { level: 'warn' });
    logger.warn({ reason }, 'WhatsApp disconnected');
    for (const fn of listeners.onDisconnected) {
      try {
        fn(reason);
      } catch (_) {
        /* ignore */
      }
    }
    // Attempt reconnect with backoff
    setTimeout(() => {
      if (!client) return;
      client.initialize().catch((err) => {
        logger.error({ err: err.message }, 'WhatsApp re-init failed');
      });
    }, 15000);
  });

  client.on('message', async (msg) => {
    try {
      await handleIncoming(msg);
    } catch (err) {
      logger.warn({ err: err.message }, 'incoming message handler error');
    }
  });

  await setDbState('initializing');
  client.initialize().catch(async (err) => {
    logger.error({ err: err.message }, 'WhatsApp initialize failed');
    await setDbState('error', { error: err.message });
  });

  return client;
}

async function handleIncoming(msg) {
  if (!msg || msg.fromMe) return;
  const body = String(msg.body || '').trim().toLowerCase();
  const triggers = ['stop', 'unsubscribe', 'no', 'بند', 'opt out', 'optout'];
  if (!triggers.some((t) => body === t || body.includes(t))) return;

  const from = String(msg.from || '').replace(/@c\.us$/, '').replace(/@s\.whatsapp\.net$/, '');
  if (!from) return;

  await queryApp(
    `INSERT INTO opt_outs (phone, reason, source)
     VALUES (?, 'reply', 'whatsapp')
     ON DUPLICATE KEY UPDATE reason = VALUES(reason), source = VALUES(source)`,
    [from]
  );
  await audit('opt_out', 'Customer opted out via reply', {
    phoneMasked: maskPhone(from),
    meta: { trigger: body.slice(0, 40) },
  });
  logger.info({ phone: maskPhone(from) }, 'opt-out recorded');

  try {
    await msg.reply('You have been unsubscribed. You will not receive further service messages.');
  } catch (_) {
    /* ignore */
  }
}

function getClient() {
  return client;
}

function isReady() {
  return ready && state === 'ready';
}

async function destroyClient() {
  if (!client) return;
  try {
    await client.destroy();
  } catch (err) {
    logger.warn({ err: err.message }, 'client destroy error');
  }
  client = null;
  ready = false;
  state = 'destroyed';
}

module.exports = {
  initWhatsApp,
  getClient,
  getState,
  getQrDataUrl,
  isReady,
  onReady,
  onDisconnected,
  destroyClient,
};
