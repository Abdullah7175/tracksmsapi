'use strict';

const path = require('path');
const fs = require('fs');
const qrcode = require('qrcode');
const { Client, LocalAuth } = require('whatsapp-web.js');
const { config } = require('../config');
const settings = require('../settings');
const { queryApp, audit } = require('../db');
const logger = require('../utils/logger');
const { maskPhone } = require('../utils/mask');

/** @type {Map<string, SessionRuntime>} */
const sessions = new Map();

const listeners = {
  onReady: [],
  onDisconnected: [],
};

/**
 * @typedef {object} SessionRuntime
 * @property {number} id
 * @property {string} clientId
 * @property {string} label
 * @property {import('whatsapp-web.js').Client|null} client
 * @property {string} state
 * @property {boolean} ready
 * @property {string|null} qrDataUrl
 * @property {Date|null} lastQrAt
 * @property {string|null} phone
 * @property {string|null} pushName
 * @property {boolean} isDefault
 */

function sessionDir(clientId) {
  return path.resolve(config.waSessionPath, clientId);
}

async function ensureAccountsTable() {
  await queryApp(`
    CREATE TABLE IF NOT EXISTS wa_accounts (
      id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      client_id VARCHAR(64) NOT NULL UNIQUE,
      label VARCHAR(64) NOT NULL,
      phone VARCHAR(32) NULL,
      push_name VARCHAR(128) NULL,
      state VARCHAR(32) NOT NULL DEFAULT 'disconnected',
      is_default TINYINT(1) NOT NULL DEFAULT 0,
      enabled TINYINT(1) NOT NULL DEFAULT 1,
      last_qr_at DATETIME NULL,
      ready_at DATETIME NULL,
      last_error TEXT NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);
}

async function persist(rt, extra = {}) {
  try {
    await queryApp(
      `UPDATE wa_accounts SET
         state = ?, phone = COALESCE(?, phone), push_name = COALESCE(?, push_name),
         last_qr_at = COALESCE(?, last_qr_at), ready_at = COALESCE(?, ready_at),
         last_error = ?, updated_at = NOW()
       WHERE id = ?`,
      [
        rt.state,
        extra.phone ?? rt.phone,
        extra.pushName ?? rt.pushName,
        extra.lastQrAt || null,
        extra.readyAt || null,
        extra.error != null ? String(extra.error).slice(0, 500) : null,
        rt.id,
      ]
    );
  } catch (err) {
    logger.warn({ err: err.message, id: rt.id }, 'wa_accounts persist failed');
  }
}

function publicSession(rt) {
  return {
    id: rt.id,
    clientId: rt.clientId,
    label: rt.label,
    state: rt.state,
    ready: rt.ready,
    hasQr: Boolean(rt.qrDataUrl),
    lastQrAt: rt.lastQrAt,
    phone: rt.phone,
    phoneMasked: rt.phone ? maskPhone(rt.phone) : null,
    pushName: rt.pushName,
    isDefault: rt.isDefault,
  };
}

function listSessions() {
  return [...sessions.values()].map(publicSession);
}

function getSession(idOrClientId) {
  const key = String(idOrClientId);
  for (const rt of sessions.values()) {
    if (String(rt.id) === key || rt.clientId === key) return rt;
  }
  return null;
}

function getQrDataUrl(idOrClientId) {
  if (idOrClientId != null) {
    const rt = getSession(idOrClientId);
    return rt?.qrDataUrl || null;
  }
  // Prefer default session with QR, else any
  for (const rt of sessions.values()) {
    if (rt.isDefault && rt.qrDataUrl) return rt.qrDataUrl;
  }
  for (const rt of sessions.values()) {
    if (rt.qrDataUrl) return rt.qrDataUrl;
  }
  return null;
}

function getState(idOrClientId) {
  if (idOrClientId != null) {
    const rt = getSession(idOrClientId);
    return rt ? publicSession(rt) : { state: 'missing', ready: false };
  }
  const readyOnes = [...sessions.values()].filter((s) => s.ready);
  const def = [...sessions.values()].find((s) => s.isDefault) || readyOnes[0] || [...sessions.values()][0];
  return {
    accounts: listSessions(),
    readyCount: readyOnes.length,
    ready: readyOnes.length > 0,
    state: def ? def.state : 'none',
    defaultId: def?.id || null,
    hasQr: Boolean(getQrDataUrl()),
  };
}

function isReady() {
  return [...sessions.values()].some((s) => s.ready && s.state === 'ready');
}

/** Prefer default ready account; else any ready. */
function getClient() {
  const rt = pickSendAccount();
  return rt ? rt.client : null;
}

function listReadyAccounts() {
  return [...sessions.values()].filter((s) => s.ready && s.client);
}

let rrIndex = 0;

/** Round-robin among ready WhatsApp accounts (for multi-number sending). */
function pickSendAccount() {
  const all = listReadyAccounts();
  if (!all.length) return null;
  const preferred = all.find((s) => s.isDefault);
  if (all.length === 1) return all[0];
  // Prefer default first slot, then rotate
  const ordered = preferred ? [preferred, ...all.filter((s) => s.id !== preferred.id)] : all;
  const pick = ordered[rrIndex % ordered.length];
  rrIndex += 1;
  return pick;
}

function onReady(fn) {
  listeners.onReady.push(fn);
}

function onDisconnected(fn) {
  listeners.onDisconnected.push(fn);
}

function emitReady(rt) {
  for (const fn of listeners.onReady) {
    try {
      fn(rt);
    } catch (_) {}
  }
}

function emitDisconnected(rt, reason) {
  for (const fn of listeners.onDisconnected) {
    try {
      fn(reason, rt);
    } catch (_) {}
  }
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
  } catch (_) {}
}

function wireClient(rt) {
  const client = rt.client;
  if (!client) return;

  client.on('qr', async (qr) => {
    rt.lastQrAt = new Date();
    rt.state = 'qr';
    rt.ready = false;
    try {
      rt.qrDataUrl = await qrcode.toDataURL(qr);
      if (settings.get('print_qr_terminal')) {
        const term = await qrcode.toString(qr, { type: 'terminal', small: true });
        console.log(`\n=== WhatsApp QR (${rt.label}) — prefer portal /whatsapp ===\n`);
        console.log(term);
      } else {
        logger.info({ account: rt.label, id: rt.id }, 'QR ready — open portal WhatsApp page to scan');
      }
    } catch (err) {
      logger.error({ err: err.message }, 'QR encode failed');
    }
    await persist(rt, { lastQrAt: rt.lastQrAt });
    await audit('wa_qr', `QR for ${rt.label}`, { meta: { id: rt.id } });
  });

  client.on('authenticated', async () => {
    rt.qrDataUrl = null;
    rt.state = 'authenticated';
    await persist(rt);
    logger.info({ account: rt.label }, 'WhatsApp authenticated');
  });

  client.on('ready', async () => {
    rt.qrDataUrl = null;
    rt.state = 'ready';
    rt.ready = true;
    try {
      const info = client.info || {};
      rt.phone = info.wid?.user ? String(info.wid.user) : rt.phone;
      rt.pushName = info.pushname || rt.pushName;
    } catch (_) {}
    await persist(rt, {
      readyAt: new Date(),
      phone: rt.phone,
      pushName: rt.pushName,
      error: null,
    });
    await audit('wa_ready', `Ready: ${rt.label}`, {
      phoneMasked: rt.phone ? maskPhone(rt.phone) : null,
    });
    logger.info({ account: rt.label, phone: rt.phone ? maskPhone(rt.phone) : null }, 'WhatsApp ready');
    emitReady(rt);
  });

  client.on('auth_failure', async (msg) => {
    rt.ready = false;
    rt.state = 'auth_failure';
    await persist(rt, { error: String(msg) });
    logger.error({ account: rt.label, msg }, 'auth_failure');
    emitDisconnected(rt, 'auth_failure');
  });

  client.on('disconnected', async (reason) => {
    rt.ready = false;
    rt.qrDataUrl = null;
    rt.state = 'disconnected';
    await persist(rt, { error: String(reason) });
    logger.warn({ account: rt.label, reason }, 'WhatsApp disconnected');
    emitDisconnected(rt, reason);
    // Soft reconnect after delay if still registered
    setTimeout(() => {
      const cur = sessions.get(rt.clientId);
      if (!cur || !cur.client || cur.state === 'destroyed') return;
      cur.client.initialize().catch((err) => {
        logger.error({ err: err.message, account: cur.label }, 're-init failed');
      });
    }, 15000);
  });

  client.on('message', async (msg) => {
    try {
      await handleIncoming(msg);
    } catch (err) {
      logger.warn({ err: err.message }, 'incoming handler error');
    }
  });
}

async function startClient(rt) {
  if (rt.client) {
    return rt;
  }

  const dataPath = sessionDir(rt.clientId);
  fs.mkdirSync(dataPath, { recursive: true });

  const puppeteerArgs = ['--disable-setuid-sandbox', '--disable-dev-shm-usage'];
  if (config.puppeteerNoSandbox) puppeteerArgs.unshift('--no-sandbox');

  rt.state = 'initializing';
  rt.ready = false;
  await persist(rt);

  const client = new Client({
    authStrategy: new LocalAuth({
      clientId: rt.clientId,
      dataPath: path.resolve(config.waSessionPath),
    }),
    puppeteer: {
      headless: true,
      args: puppeteerArgs,
    },
  });

  rt.client = client;
  wireClient(rt);

  client.initialize().catch(async (err) => {
    logger.error({ err: err.message, account: rt.label }, 'initialize failed');
    rt.state = 'error';
    await persist(rt, { error: err.message });
  });

  return rt;
}

function slugify(label) {
  const base = String(label || 'wa')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40) || 'wa';
  return `${base}-${Date.now().toString(36)}`;
}

async function createAccount({ label, setDefault = false } = {}) {
  await ensureAccountsTable();
  const name = String(label || 'WhatsApp').trim().slice(0, 64) || 'WhatsApp';
  const clientId = slugify(name);

  if (setDefault) {
    await queryApp('UPDATE wa_accounts SET is_default = 0');
  }

  const [cnt] = await queryApp('SELECT COUNT(*) AS c FROM wa_accounts');
  const makeDefault = setDefault || cnt[0].c === 0;

  const [ins] = await queryApp(
    `INSERT INTO wa_accounts (client_id, label, state, is_default, enabled)
     VALUES (?, ?, 'created', ?, 1)`,
    [clientId, name, makeDefault ? 1 : 0]
  );

  const rt = {
    id: ins.insertId,
    clientId,
    label: name,
    client: null,
    state: 'created',
    ready: false,
    qrDataUrl: null,
    lastQrAt: null,
    phone: null,
    pushName: null,
    isDefault: Boolean(makeDefault),
  };
  sessions.set(clientId, rt);
  await startClient(rt);
  await audit('wa_account_create', `Created ${name}`, { meta: { id: rt.id } });
  return publicSession(rt);
}

async function setDefaultAccount(id) {
  const rt = getSession(id);
  if (!rt) throw Object.assign(new Error('not_found'), { status: 404 });
  await queryApp('UPDATE wa_accounts SET is_default = 0');
  await queryApp('UPDATE wa_accounts SET is_default = 1 WHERE id = ?', [rt.id]);
  for (const s of sessions.values()) s.isDefault = s.id === rt.id;
  return publicSession(rt);
}

async function logoutAccount(id) {
  const rt = getSession(id);
  if (!rt) throw Object.assign(new Error('not_found'), { status: 404 });
  try {
    if (rt.client) {
      try {
        await rt.client.logout();
      } catch (_) {}
      try {
        await rt.client.destroy();
      } catch (_) {}
    }
  } finally {
    rt.client = null;
    rt.ready = false;
    rt.qrDataUrl = null;
    rt.state = 'logged_out';
    rt.phone = null;
    rt.pushName = null;
    await persist(rt, { error: null, phone: null, pushName: null });
  }
  // Remove LocalAuth folder so next start needs fresh QR
  try {
    fs.rmSync(path.resolve(config.waSessionPath, `session-${rt.clientId}`), {
      recursive: true,
      force: true,
    });
  } catch (_) {}
  await audit('wa_logout', `Logged out ${rt.label}`, { meta: { id: rt.id } });
  return publicSession(rt);
}

async function reconnectAccount(id) {
  const rt = getSession(id);
  if (!rt) throw Object.assign(new Error('not_found'), { status: 404 });
  if (rt.client) {
    try {
      await rt.client.destroy();
    } catch (_) {}
    rt.client = null;
  }
  rt.ready = false;
  rt.qrDataUrl = null;
  rt.state = 'reconnecting';
  await startClient(rt);
  return publicSession(rt);
}

async function deleteAccount(id) {
  const rt = getSession(id);
  if (!rt) throw Object.assign(new Error('not_found'), { status: 404 });
  await logoutAccount(id);
  await queryApp('DELETE FROM wa_accounts WHERE id = ?', [rt.id]);
  sessions.delete(rt.clientId);
  await audit('wa_account_delete', `Deleted ${rt.label}`, { meta: { id: rt.id } });
  return { ok: true };
}

async function loadAccountsFromDb() {
  await ensureAccountsTable();
  const [rows] = await queryApp('SELECT * FROM wa_accounts WHERE enabled = 1 ORDER BY id ASC');
  for (const row of rows) {
    if (sessions.has(row.client_id)) continue;
    sessions.set(row.client_id, {
      id: row.id,
      clientId: row.client_id,
      label: row.label,
      client: null,
      state: row.state || 'disconnected',
      ready: false,
      qrDataUrl: null,
      lastQrAt: row.last_qr_at ? new Date(row.last_qr_at) : null,
      phone: row.phone,
      pushName: row.push_name,
      isDefault: Boolean(row.is_default),
    });
  }
  return rows;
}

/**
 * Boot: restore saved sessions (no terminal QR). Does not create a session
 * automatically — user adds from portal.
 */
async function initWhatsApp() {
  await ensureAccountsTable();
  const rows = await loadAccountsFromDb();
  if (!settings.get('wa_auto_restore')) {
    logger.info('WA auto-restore disabled — connect from portal');
    return;
  }
  if (!rows.length) {
    logger.info('No WhatsApp accounts yet — open portal → WhatsApp to connect');
    return;
  }
  for (const row of rows) {
    const rt = sessions.get(row.client_id);
    if (!rt) continue;
    await startClient(rt);
  }
}

async function destroyClient() {
  for (const rt of sessions.values()) {
    if (!rt.client) continue;
    try {
      await rt.client.destroy();
    } catch (err) {
      logger.warn({ err: err.message, account: rt.label }, 'destroy error');
    }
    rt.client = null;
    rt.ready = false;
    rt.state = 'destroyed';
  }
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
  listSessions,
  getSession,
  createAccount,
  setDefaultAccount,
  logoutAccount,
  reconnectAccount,
  deleteAccount,
  publicSession,
  listReadyAccounts,
  pickSendAccount,
};
