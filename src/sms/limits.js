'use strict';

/**
 * SMS-only daily counters — independent from WhatsApp warmup/counters.
 * Keys: YYYY-MM-DD#sms  or  YYYY-MM-DD#sms#<gatewayId>
 */

const { queryApp, withAppTransaction } = require('../db');
const { dayKey } = require('../utils/time');
const logger = require('../utils/logger');

const DEVICE_MIN_GAP_MS = 15_000; // hard floor per device
const lastSendAtByGateway = new Map();

function smsCounterKey(today, gatewayId) {
  if (gatewayId != null) return `${today}#sms#${gatewayId}`;
  return `${today}#sms`;
}

function getSmsRuntime() {
  const settings = require('../settings');
  const get = (k, def) => {
    const v = settings.get(k);
    return v == null || v === '' ? def : v;
  };
  return {
    dailyLimit: Number(get('sms_daily_limit', 300)),
    minDelaySec: Math.max(15, Number(get('sms_min_delay_sec', 20))),
    maxDelaySec: Math.max(15, Number(get('sms_max_delay_sec', 45))),
    batchPauseAfter: Number(get('sms_batch_pause_after', 40)),
    batchPauseMinMin: Number(get('sms_batch_pause_min', 3)),
    batchPauseMaxMin: Number(get('sms_batch_pause_max', 6)),
    sendStartHour: Number(get('sms_send_start_hour', get('send_start_hour', 9))),
    sendEndHour: Number(get('sms_send_end_hour', get('send_end_hour', 18))),
    circuitFailures: Number(get('sms_circuit_breaker_failures', 5)),
  };
}

async function getSmsCount(key) {
  const [rows] = await queryApp(
    'SELECT sent_count, limit_applied FROM daily_counters WHERE day_key = ?',
    [key]
  );
  if (!rows.length) return { sent: 0, limitApplied: 0 };
  return { sent: rows[0].sent_count, limitApplied: rows[0].limit_applied };
}

async function reserveSmsSlot(gatewayId = null) {
  const today = dayKey();
  const rt = getSmsRuntime();
  const key = smsCounterKey(today, gatewayId);
  const limit = rt.dailyLimit;

  return withAppTransaction(async (conn) => {
    await conn.query(
      `INSERT INTO daily_counters (day_key, sent_count, limit_applied)
       VALUES (?, 0, ?)
       ON DUPLICATE KEY UPDATE limit_applied = VALUES(limit_applied)`,
      [key, limit]
    );
    const [rows] = await conn.query(
      'SELECT sent_count FROM daily_counters WHERE day_key = ? FOR UPDATE',
      [key]
    );
    const sent = rows[0].sent_count;
    if (sent >= limit) {
      return { ok: false, remaining: 0, limit, sent, dayKey: key, gatewayId };
    }
    await conn.query(
      'UPDATE daily_counters SET sent_count = sent_count + 1, limit_applied = ? WHERE day_key = ?',
      [limit, key]
    );
    return {
      ok: true,
      remaining: limit - sent - 1,
      limit,
      sent: sent + 1,
      dayKey: key,
      gatewayId,
    };
  });
}

async function releaseSmsSlot(forKey) {
  if (!forKey) return;
  await queryApp(
    `UPDATE daily_counters
     SET sent_count = GREATEST(0, sent_count - 1)
     WHERE day_key = ? AND sent_count > 0`,
    [forKey]
  );
}

async function getSmsQuotaStatus(gatewayId = null) {
  const today = dayKey();
  const rt = getSmsRuntime();
  const key = smsCounterKey(today, gatewayId);
  const { sent } = await getSmsCount(key);
  return {
    dayKey: key,
    sent,
    limit: rt.dailyLimit,
    remaining: Math.max(0, rt.dailyLimit - sent),
  };
}

async function waitDeviceGap(gatewayId) {
  if (gatewayId == null) return;
  const last = lastSendAtByGateway.get(gatewayId) || 0;
  const wait = DEVICE_MIN_GAP_MS - (Date.now() - last);
  if (wait > 0) {
    await new Promise((r) => setTimeout(r, wait));
  }
}

function markDeviceSent(gatewayId) {
  if (gatewayId != null) lastSendAtByGateway.set(gatewayId, Date.now());
}

/** SMS circuit breaker state (in-memory + DB row optional). */
let smsFailures = 0;
let smsPaused = false;
let smsPauseReason = null;

function getSmsCircuitState() {
  return { paused: smsPaused, failures: smsFailures, reason: smsPauseReason };
}

async function bumpSmsFailures() {
  const rt = getSmsRuntime();
  smsFailures += 1;
  if (smsFailures >= rt.circuitFailures) {
    smsPaused = true;
    smsPauseReason = `sms_circuit_${smsFailures}_failures`;
    try {
      const { audit } = require('../db');
      await audit('sms_circuit_open', smsPauseReason, { level: 'warn' });
    } catch (_) {}
    logger.warn({ smsFailures }, 'SMS circuit breaker open');
  }
}

async function resetSmsFailures() {
  smsFailures = 0;
  if (smsPaused && String(smsPauseReason || '').startsWith('sms_circuit_')) {
    smsPaused = false;
    smsPauseReason = null;
  }
}

function setSmsPaused(paused, reason = null) {
  smsPaused = Boolean(paused);
  smsPauseReason = paused ? reason || 'manual' : null;
}

module.exports = {
  DEVICE_MIN_GAP_MS,
  smsCounterKey,
  getSmsRuntime,
  getSmsCount,
  reserveSmsSlot,
  releaseSmsSlot,
  getSmsQuotaStatus,
  waitDeviceGap,
  markDeviceSent,
  getSmsCircuitState,
  bumpSmsFailures,
  resetSmsFailures,
  setSmsPaused,
};
