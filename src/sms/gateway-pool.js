'use strict';

const { queryApp } = require('../db');
const { createClient } = require('./gateway-client');
const {
  reserveSmsSlot,
  releaseSmsSlot,
  getSmsCount,
  smsCounterKey,
  getSmsRuntime,
  waitDeviceGap,
  markDeviceSent,
  getSmsCircuitState,
  bumpSmsFailures,
  resetSmsFailures,
} = require('./limits');
const { dayKey } = require('../utils/time');
const logger = require('../utils/logger');
const { maskPhone } = require('../utils/mask');

let rrIndex = 0;
const healthCache = new Map(); // id -> { ok, at, error }

async function ensureGatewaysTable() {
  await queryApp(`
    CREATE TABLE IF NOT EXISTS sms_gateways (
      id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      name VARCHAR(64) NOT NULL,
      base_url VARCHAR(255) NOT NULL,
      username VARCHAR(128) NOT NULL DEFAULT '',
      password VARCHAR(255) NOT NULL DEFAULT '',
      sim_slot INT NULL,
      enabled TINYINT(1) NOT NULL DEFAULT 1,
      daily_limit INT UNSIGNED NOT NULL DEFAULT 300,
      priority INT NOT NULL DEFAULT 100,
      payload_format VARCHAR(32) NOT NULL DEFAULT 'textMessage',
      send_path VARCHAR(64) NOT NULL DEFAULT '/messages',
      health_path VARCHAR(64) NOT NULL DEFAULT '/',
      timeout_ms INT UNSIGNED NOT NULL DEFAULT 15000,
      last_health_ok TINYINT(1) NULL,
      last_health_at DATETIME NULL,
      last_error VARCHAR(255) NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      INDEX idx_sms_gw_enabled (enabled, priority)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);
}

async function listGateways({ enabledOnly = false } = {}) {
  await ensureGatewaysTable();
  const where = enabledOnly ? 'WHERE enabled = 1' : '';
  const [rows] = await queryApp(
    `SELECT * FROM sms_gateways ${where} ORDER BY priority ASC, id ASC`
  );
  return rows;
}

async function getGateway(id) {
  await ensureGatewaysTable();
  const [rows] = await queryApp('SELECT * FROM sms_gateways WHERE id = ?', [id]);
  return rows[0] || null;
}

async function upsertGateway(data) {
  await ensureGatewaysTable();
  if (data.id) {
    await queryApp(
      `UPDATE sms_gateways SET
         name = ?, base_url = ?, username = ?, password = ?,
         sim_slot = ?, enabled = ?, daily_limit = ?, priority = ?,
         payload_format = ?, send_path = ?, health_path = ?, timeout_ms = ?,
         updated_at = NOW()
       WHERE id = ?`,
      [
        data.name,
        data.base_url,
        data.username || '',
        data.password || '',
        data.sim_slot != null ? data.sim_slot : null,
        data.enabled ? 1 : 0,
        data.daily_limit || 300,
        data.priority != null ? data.priority : 100,
        data.payload_format || 'textMessage',
        data.send_path || '/messages',
        data.health_path || '/',
        data.timeout_ms || 15000,
        data.id,
      ]
    );
    return getGateway(data.id);
  }
  const [ins] = await queryApp(
    `INSERT INTO sms_gateways
      (name, base_url, username, password, sim_slot, enabled, daily_limit, priority,
       payload_format, send_path, health_path, timeout_ms)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      data.name,
      data.base_url,
      data.username || '',
      data.password || '',
      data.sim_slot != null ? data.sim_slot : null,
      data.enabled === false ? 0 : 1,
      data.daily_limit || 300,
      data.priority != null ? data.priority : 100,
      data.payload_format || 'textMessage',
      data.send_path || '/messages',
      data.health_path || '/',
      data.timeout_ms || 15000,
    ]
  );
  return getGateway(ins.insertId);
}

async function deleteGateway(id) {
  await ensureGatewaysTable();
  const [r] = await queryApp('DELETE FROM sms_gateways WHERE id = ?', [id]);
  return r.affectedRows || 0;
}

async function persistHealth(id, ok, errorText) {
  await queryApp(
    `UPDATE sms_gateways SET last_health_ok = ?, last_health_at = NOW(), last_error = ? WHERE id = ?`,
    [ok ? 1 : 0, errorText ? String(errorText).slice(0, 255) : null, id]
  );
  healthCache.set(id, { ok, at: Date.now(), error: errorText || null });
}

async function checkDeviceHealth(device, { force = false } = {}) {
  const cached = healthCache.get(device.id);
  if (!force && cached && Date.now() - cached.at < 30_000) {
    return { ok: cached.ok, errorText: cached.error };
  }
  const client = createClient(device);
  const h = await client.healthCheck();
  await persistHealth(device.id, h.ok, h.errorText || null);
  return h;
}

async function pickGateway() {
  const circuit = getSmsCircuitState();
  if (circuit.paused) {
    return { ok: false, errorCode: 'sms_circuit_open', errorText: circuit.reason };
  }

  const devices = await listGateways({ enabledOnly: true });
  if (!devices.length) {
    return { ok: false, errorCode: 'sms_no_gateway', errorText: 'No enabled SMS gateway' };
  }

  const today = dayKey();
  const rt = getSmsRuntime();
  const n = devices.length;

  for (let i = 0; i < n; i += 1) {
    const idx = (rrIndex + i) % n;
    const device = devices[idx];
    const health = await checkDeviceHealth(device);
    if (!health.ok) continue;

    const deviceLimit = Number(device.daily_limit) || rt.dailyLimit;
    const key = smsCounterKey(today, device.id);
    const { sent } = await getSmsCount(key);
    if (sent >= deviceLimit) continue;

    // Also respect global SMS cap
    const globalKey = smsCounterKey(today, null);
    const global = await getSmsCount(globalKey);
    if (global.sent >= rt.dailyLimit) {
      return { ok: false, errorCode: 'sms_daily_limit', errorText: 'Global SMS daily limit reached' };
    }

    rrIndex = idx + 1;
    return { ok: true, device };
  }

  return {
    ok: false,
    errorCode: 'sms_all_unavailable',
    errorText: 'All SMS gateways unhealthy or at daily cap',
  };
}

/**
 * Reserve quota + send via next healthy gateway.
 */
async function sendViaPool({ phoneE164, text, messageId }) {
  const picked = await pickGateway();
  if (!picked.ok) {
    if (picked.errorCode === 'sms_all_unavailable') {
      await bumpSmsFailures();
    }
    return {
      ok: false,
      errorCode: picked.errorCode,
      errorText: picked.errorText,
      retryable: picked.errorCode !== 'sms_no_gateway',
    };
  }

  const device = picked.device;
  const globalQuota = await reserveSmsSlot(null);
  if (!globalQuota.ok) {
    return {
      ok: false,
      errorCode: 'sms_daily_limit',
      errorText: 'Global SMS daily limit reached',
      retryable: false,
    };
  }
  const deviceQuota = await reserveSmsSlot(device.id);
  if (!deviceQuota.ok) {
    await releaseSmsSlot(globalQuota.dayKey);
    return {
      ok: false,
      errorCode: 'sms_device_limit',
      errorText: `Device ${device.id} daily limit reached`,
      retryable: false,
      gatewayId: device.id,
    };
  }

  try {
    await waitDeviceGap(device.id);
    const client = createClient(device);
    const result = await client.sendSms({ phoneE164, text });
    if (!result.ok) {
      await releaseSmsSlot(globalQuota.dayKey);
      await releaseSmsSlot(deviceQuota.dayKey);
      await bumpSmsFailures();
      await persistHealth(device.id, false, result.errorText);
      logger.warn(
        { gatewayId: device.id, phone: maskPhone(phoneE164), err: result.errorCode },
        'sms send failed'
      );
      return {
        ok: false,
        errorCode: result.errorCode,
        errorText: result.errorText,
        retryable: result.retryable,
        gatewayId: device.id,
      };
    }
    markDeviceSent(device.id);
    await resetSmsFailures();
    await persistHealth(device.id, true, null);
    logger.info(
      { gatewayId: device.id, phone: maskPhone(phoneE164), messageId },
      'sms sent via gateway'
    );
    return {
      ok: true,
      providerId: result.providerId,
      gatewayId: device.id,
    };
  } catch (err) {
    await releaseSmsSlot(globalQuota.dayKey);
    await releaseSmsSlot(deviceQuota.dayKey);
    await bumpSmsFailures();
    return {
      ok: false,
      errorCode: 'sms_exception',
      errorText: String(err.message || 'sms error').slice(0, 200),
      retryable: true,
      gatewayId: device.id,
    };
  }
}

module.exports = {
  ensureGatewaysTable,
  listGateways,
  getGateway,
  upsertGateway,
  deleteGateway,
  checkDeviceHealth,
  pickGateway,
  sendViaPool,
};
