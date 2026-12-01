'use strict';

/**
 * Channel router for SMS / hybrid modes ONLY.
 * When send_channel_mode=whatsapp, the worker never calls this file —
 * existing WhatsApp path runs unchanged.
 */

const { queryApp, audit } = require('../db');
const settings = require('../settings');
const { sendVia } = require('./index');
const { isReady } = require('../whatsapp/client');
const { getQuotaStatus } = require('../queue/limits');
const {
  getSmsCircuitState,
  getSmsRuntime,
  resetSmsFailures,
} = require('../sms/limits');
const { buildSmsMessageForRow } = require('../sms/templates');
const logger = require('../utils/logger');
const { maskPhone } = require('../utils/mask');
const { randomInt, sleep, hourInTz } = require('../utils/time');

async function ensureMessageChannelColumns() {
  const alters = [
    `ALTER TABLE messages ADD COLUMN channel VARCHAR(16) NULL`,
    `ALTER TABLE messages ADD COLUMN fallback_from VARCHAR(16) NULL`,
    `ALTER TABLE messages ADD COLUMN sms_gateway_id INT NULL`,
    `ALTER TABLE messages ADD COLUMN provider_message_id VARCHAR(100) NULL`,
    `ALTER TABLE messages ADD COLUMN channel_error VARCHAR(255) NULL`,
  ];
  for (const sql of alters) {
    try {
      await queryApp(sql);
    } catch (_) {
      /* column exists */
    }
  }
}

async function recordCustomerSend(phone, messageId, imeis) {
  await queryApp(
    `INSERT INTO customer_sends (phone, last_sent_at, last_message_id, object_imeis)
     VALUES (?, NOW(), ?, ?)
     ON DUPLICATE KEY UPDATE
       last_sent_at = NOW(),
       last_message_id = VALUES(last_message_id),
       object_imeis = VALUES(object_imeis)`,
    [phone, messageId, imeis || null]
  );
}

async function markSheetSent(messageId) {
  await queryApp(
    `UPDATE offline_sheet SET status = 'sent' WHERE queued_message_id = ?`,
    [messageId]
  );
}

/**
 * Claim exclusive send right: only transition pending/sending → in-flight channel claim.
 * Prevents double-send across crash/restart.
 */
async function claimForChannel(messageId, channel) {
  const [r] = await queryApp(
    `UPDATE messages SET
       channel = ?,
       channel_error = NULL,
       updated_at = NOW()
     WHERE id = ?
       AND status IN ('pending', 'sending')
       AND (channel IS NULL OR channel = '' OR channel = ?)`,
    [channel, messageId, channel]
  );
  return r.affectedRows === 1;
}

async function markSent(msg, { channel, fallbackFrom, providerId, smsGatewayId, dryRun }) {
  if (dryRun) {
    await queryApp(
      `UPDATE messages SET status = 'sent', sent_at = NOW(), dry_run = 1,
         error_reason = 'dry_run_simulated', channel = ?, fallback_from = ?,
         provider_message_id = ?, sms_gateway_id = ?, channel_error = NULL
       WHERE id = ? AND status IN ('pending','sending')`,
      [channel, fallbackFrom || null, providerId || null, smsGatewayId || null, msg.id]
    );
    // dry-run: do NOT write customer_sends (same as WA dry-run fix)
    return;
  }
  const [r] = await queryApp(
    `UPDATE messages SET status = 'sent', sent_at = NOW(), dry_run = 0,
       error_reason = NULL, channel = ?, fallback_from = ?,
       provider_message_id = ?, sms_gateway_id = ?, channel_error = NULL
     WHERE id = ? AND status IN ('pending','sending') AND status <> 'sent'`,
    [channel, fallbackFrom || null, providerId || null, smsGatewayId || null, msg.id]
  );
  if (r.affectedRows !== 1) {
    logger.warn({ id: msg.id, channel }, 'markSent skipped — already finalized');
    return;
  }
  await recordCustomerSend(msg.phone, msg.id, msg.object_imeis);
  await markSheetSent(msg.id);
}

async function markFailed(msg, reason, channelError) {
  await queryApp(
    `UPDATE messages SET status = 'failed', error_reason = ?, channel_error = ? WHERE id = ?`,
    [String(reason).slice(0, 250), channelError ? String(channelError).slice(0, 255) : null, msg.id]
  );
}

async function markSkipped(msg, reason) {
  await queryApp(
    `UPDATE messages SET status = 'skipped', error_reason = ? WHERE id = ?`,
    [String(reason).slice(0, 250), msg.id]
  );
}

async function requeue(msg, reason, delayMin = 5) {
  await queryApp(
    `UPDATE messages SET status = 'pending', error_reason = ?,
       next_attempt_at = DATE_ADD(NOW(), INTERVAL ? MINUTE),
       attempts = GREATEST(0, attempts - 1)
     WHERE id = ? AND status IN ('pending','sending')`,
    [String(reason).slice(0, 250), delayMin, msg.id]
  );
}

function hybridFallbackWhenWaUnavailable() {
  const v = settings.get('hybrid_fallback_when_wa_unavailable');
  if (v == null || v === '') return true;
  return Boolean(v);
}

async function whatsappUnavailableReason() {
  if (!isReady()) return 'wa_not_ready';
  try {
    const q = await getQuotaStatus();
    if (q.remaining <= 0) return 'wa_daily_quota';
  } catch (_) {}
  return null;
}

function isSmsWindowOpen() {
  const rt = getSmsRuntime();
  const h = hourInTz();
  return h >= rt.sendStartHour && h < rt.sendEndHour;
}

async function resolveSmsText(msg) {
  // Prefer SMS-specific short template when available
  try {
    const built = await buildSmsMessageForRow({
      phone: msg.phone,
      object_names: msg.object_names,
      object_imeis: msg.object_imeis,
      oldest_offline_at: null,
    });
    if (built && built.text) return built.text;
  } catch (_) {}
  return msg.text;
}

async function sendSmsPath(msg, { phoneMasked, simulate, fallbackFrom }) {
  const circuit = getSmsCircuitState();
  if (circuit.paused) {
    await requeue(msg, circuit.reason || 'sms_circuit_open', 15);
    return { ok: false, stalled: true };
  }
  if (!isSmsWindowOpen() && !simulate) {
    await requeue(msg, 'sms_outside_window', 30);
    return { ok: false, stalled: true };
  }

  if (!(await claimForChannel(msg.id, 'sms'))) {
    logger.warn({ id: msg.id }, 'SMS claim failed — already claimed/sent');
    return { ok: false };
  }

  const text = await resolveSmsText(msg);
  const result = await sendVia('sms', {
    phone: msg.phone,
    text,
    messageId: msg.id,
    dryRun: simulate,
  });

  if (result.ok) {
    await markSent(msg, {
      channel: 'sms',
      fallbackFrom: fallbackFrom || null,
      providerId: result.providerId,
      smsGatewayId: result.smsGatewayId,
      dryRun: simulate,
    });
    if (!simulate) await resetSmsFailures();
    await audit('message_sent_sms', `sms #${msg.id}`, { phoneMasked });
    logger.info(
      { id: msg.id, phone: phoneMasked, channel: 'sms', fallbackFrom: fallbackFrom || null },
      'message sent'
    );
    const rt = getSmsRuntime();
    await sleep(randomInt(rt.minDelaySec, rt.maxDelaySec) * 1000);
    return { ok: true, channel: 'sms' };
  }

  if (result.retryable) {
    await requeue(msg, result.errorCode || 'sms_retry', 5);
    return { ok: false, retryable: true };
  }
  await markFailed(msg, result.errorCode || 'sms_failed', result.errorText);
  return { ok: false };
}

/**
 * Entry used by worker when mode is sms | hybrid.
 */
async function deliverQueuedMessage(msg, { phoneMasked, simulate }) {
  await ensureMessageChannelColumns();
  const mode = String(settings.get('send_channel_mode') || 'whatsapp').toLowerCase();

  // Already successfully sent (idempotent)
  const [existing] = await queryApp('SELECT id, status, channel FROM messages WHERE id = ?', [
    msg.id,
  ]);
  if (existing[0] && existing[0].status === 'sent') {
    logger.info({ id: msg.id }, 'deliverQueuedMessage skip — already sent');
    return { ok: true, already: true };
  }

  if (mode === 'sms') {
    return sendSmsPath(msg, { phoneMasked, simulate, fallbackFrom: null });
  }

  if (mode !== 'hybrid') {
    // Safety: should not be called for whatsapp mode
    logger.warn({ mode }, 'channel-router invoked with unexpected mode');
    return { ok: false };
  }

  // ── Hybrid: WhatsApp first, SMS fallback ───────────────────────────
  let waBlocked = await whatsappUnavailableReason();
  if (waBlocked && hybridFallbackWhenWaUnavailable()) {
    logger.info({ id: msg.id, reason: waBlocked }, 'hybrid → SMS (WA unavailable)');
    return sendSmsPath(msg, { phoneMasked, simulate, fallbackFrom: 'whatsapp' });
  }
  if (waBlocked && !hybridFallbackWhenWaUnavailable()) {
    await requeue(msg, waBlocked, 10);
    return { ok: false, stalled: true };
  }

  if (!(await claimForChannel(msg.id, 'whatsapp'))) {
    return { ok: false };
  }

  const waResult = await sendVia('whatsapp', {
    phone: msg.phone,
    text: msg.text,
    messageId: msg.id,
    dryRun: simulate,
  });

  if (waResult.ok) {
    await markSent(msg, {
      channel: 'whatsapp',
      fallbackFrom: null,
      providerId: waResult.providerId,
      dryRun: simulate,
    });
    await audit('message_sent', `wa #${msg.id}`, { phoneMasked });
    logger.info({ id: msg.id, phone: phoneMasked, channel: 'whatsapp' }, 'message sent');
    return { ok: true, channel: 'whatsapp' };
  }

  if (waResult.notOnWhatsapp || waResult.errorCode === 'not_on_whatsapp') {
    logger.info({ id: msg.id, phone: phoneMasked }, 'hybrid fallback — not on WhatsApp');
    // Clear channel claim so SMS can claim
    await queryApp(`UPDATE messages SET channel = NULL WHERE id = ? AND status IN ('pending','sending')`, [
      msg.id,
    ]);
    return sendSmsPath(msg, { phoneMasked, simulate, fallbackFrom: 'whatsapp' });
  }

  if (waResult.retryable) {
    const attempts = (msg.attempts || 0) + 1;
    const maxAttempts = msg.max_attempts || 2;
    if (attempts >= maxAttempts && hybridFallbackWhenWaUnavailable()) {
      await queryApp(`UPDATE messages SET channel = NULL WHERE id = ? AND status IN ('pending','sending')`, [
        msg.id,
      ]);
      return sendSmsPath(msg, { phoneMasked, simulate, fallbackFrom: 'whatsapp' });
    }
    await requeue(msg, waResult.errorCode || 'wa_retry', 5);
    return { ok: false, retryable: true };
  }

  // Non-retryable WA failure → SMS fallback
  await queryApp(`UPDATE messages SET channel = NULL WHERE id = ? AND status IN ('pending','sending')`, [
    msg.id,
  ]);
  return sendSmsPath(msg, { phoneMasked, simulate, fallbackFrom: 'whatsapp' });
}

module.exports = {
  deliverQueuedMessage,
  ensureMessageChannelColumns,
  claimForChannel,
};
