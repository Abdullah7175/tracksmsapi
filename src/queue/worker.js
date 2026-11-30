'use strict';

const { queryApp, audit } = require('../db');
const { reserveSendSlot, releaseSendSlot, getQuotaStatus } = require('./limits');
const { isReady, pickSendAccount } = require('../whatsapp/client');
const { isWithinSendingWindow, randomInt, sleep } = require('../utils/time');
const { toWhatsAppId } = require('../utils/phone');
const { maskPhone } = require('../utils/mask');
const { isOptedOut } = require('../campaign/offline-sheet');
const settings = require('../settings');
const logger = require('../utils/logger');

let running = false;
let stopping = false;
let busy = false;
let loopTimer = null;
let lastWindowLogAt = 0;

async function ensureWorkerRow() {
  await queryApp(
    `INSERT IGNORE INTO worker_state
      (id, paused, pause_reason, consecutive_failures, messages_since_batch_pause)
     VALUES (1, 0, NULL, 0, 0)`
  );
}

async function getWorkerState() {
  await ensureWorkerRow();
  const [rows] = await queryApp('SELECT * FROM worker_state WHERE id = 1');
  return rows[0];
}

async function setPaused(paused, reason = null) {
  await ensureWorkerRow();
  await queryApp(
    `UPDATE worker_state SET paused = ?, pause_reason = ?, updated_at = NOW() WHERE id = 1`,
    [paused ? 1 : 0, reason]
  );
  await audit(paused ? 'worker_pause' : 'worker_resume', reason || (paused ? 'paused' : 'resumed'));
  logger.warn({ paused, reason }, 'worker pause state changed');
}

async function bumpFailures() {
  await queryApp(
    `UPDATE worker_state SET consecutive_failures = consecutive_failures + 1 WHERE id = 1`
  );
  const st = await getWorkerState();
  const maxFail = settings.runtime().circuitBreakerFailures;
  if (st.consecutive_failures >= maxFail) {
    await setPaused(true, `circuit_breaker_${st.consecutive_failures}_failures`);
  }
  return st.consecutive_failures;
}

async function resetFailures() {
  await queryApp(
    `UPDATE worker_state SET consecutive_failures = 0 WHERE id = 1`
  );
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

async function pickNextMessage() {
  const [rows] = await queryApp(
    `SELECT * FROM messages
     WHERE status = 'pending'
       AND (next_attempt_at IS NULL OR next_attempt_at <= NOW())
     ORDER BY id ASC
     LIMIT 1`
  );
  return rows[0] || null;
}

async function processOne(msg) {
  const phoneMasked = maskPhone(msg.phone);

  // Claim
  const [claim] = await queryApp(
    `UPDATE messages SET status = 'sending', attempts = attempts + 1, updated_at = NOW()
     WHERE id = ? AND status = 'pending'`,
    [msg.id]
  );
  if (claim.affectedRows !== 1) return;

  if (await isOptedOut(msg.phone)) {
    await queryApp(
      `UPDATE messages SET status = 'skipped', error_reason = 'opted_out' WHERE id = ?`,
      [msg.id]
    );
    return;
  }

  const rt = settings.runtime();

  // Dedup: recent send unless force
  if (!msg.force_send) {
    const minDays = rt.dedupDays;
    const [recent] = await queryApp(
      `SELECT id FROM messages
       WHERE phone = ? AND status = 'sent' AND id <> ?
         AND sent_at >= DATE_SUB(NOW(), INTERVAL ? DAY)
       LIMIT 1`,
      [msg.phone, msg.id, minDays]
    );
    if (recent.length) {
      await queryApp(
        `UPDATE messages SET status = 'skipped', error_reason = 'dedup_window' WHERE id = ?`,
        [msg.id]
      );
      return;
    }
  }

  const account = (!rt.dryRun && !msg.dry_run) ? pickSendAccount() : null;
  const quota = await reserveSendSlot(account ? account.id : null);
  if (!quota.ok) {
    // Put back to pending — daily cap reached
    await queryApp(
      `UPDATE messages SET status = 'pending', attempts = GREATEST(0, attempts - 1),
         error_reason = 'daily_limit_reached' WHERE id = ?`,
      [msg.id]
    );
    logger.warn({ quota }, 'daily limit reached — worker idle until tomorrow');
    await audit('daily_limit', `Daily limit ${quota.limit} reached`, { level: 'warn' });
    // Sleep until next tick; scheduler will resume next day
    await sleep(60_000);
    return;
  }

  try {
    if (rt.dryRun || msg.dry_run) {
      await sleep(randomInt(500, 1500));
      await queryApp(
        `UPDATE messages SET status = 'sent', sent_at = NOW(), error_reason = 'dry_run_simulated', dry_run = 1
         WHERE id = ?`,
        [msg.id]
      );
      await recordCustomerSend(msg.phone, msg.id, msg.object_imeis);
      await markSheetSent(msg.id);
      await resetFailures();
      logger.info({ id: msg.id, phone: phoneMasked, dryRun: true }, 'message sent (simulated)');
      return;
    }

    if (!isReady() || !account) {
      await releaseSendSlot(quota.dayKey);
      await queryApp(
        `UPDATE messages SET status = 'pending', attempts = GREATEST(0, attempts - 1),
           error_reason = 'wa_not_ready' WHERE id = ?`,
        [msg.id]
      );
      await setPaused(true, 'whatsapp_not_ready');
      return;
    }

    const wa = account.client;
    if (!wa) {
      await releaseSendSlot(quota.dayKey);
      await queryApp(
        `UPDATE messages SET status = 'pending', attempts = GREATEST(0, attempts - 1),
           error_reason = 'wa_no_client' WHERE id = ?`,
        [msg.id]
      );
      return;
    }
    const jid = toWhatsAppId(msg.phone);

    let numberId = null;
    try {
      numberId = await wa.getNumberId(jid);
    } catch (_) {
      numberId = null;
    }
    if (!numberId) {
      await releaseSendSlot(quota.dayKey);
      await queryApp(
        `UPDATE messages SET status = 'skipped', error_reason = 'not_on_whatsapp' WHERE id = ?`,
        [msg.id]
      );
      logger.info({ id: msg.id, phone: phoneMasked }, 'skipped — not on WhatsApp');
      return;
    }

    const chatId = numberId._serialized || jid;
    const chat = await wa.getChatById(chatId);
    const typingSec = randomInt(rt.typingMinSec, rt.typingMaxSec);
    try {
      await chat.sendStateTyping();
    } catch (_) {
      /* ignore */
    }
    await sleep(typingSec * 1000);

    await wa.sendMessage(chatId, msg.text);

    await queryApp(
      `UPDATE messages SET status = 'sent', sent_at = NOW(), error_reason = NULL WHERE id = ?`,
      [msg.id]
    );
    await recordCustomerSend(msg.phone, msg.id, msg.object_imeis);
    await markSheetSent(msg.id);
    await resetFailures();
    logger.info({ id: msg.id, phone: phoneMasked }, 'message sent');
    await audit('message_sent', `sent #${msg.id}`, { phoneMasked });
  } catch (err) {
    await releaseSendSlot(quota.dayKey);
    const attempts = msg.attempts + 1;
    const maxAttempts = msg.max_attempts || 2;
    if (attempts >= maxAttempts) {
      await queryApp(
        `UPDATE messages SET status = 'failed', error_reason = ? WHERE id = ?`,
        [String(err.message).slice(0, 250), msg.id]
      );
    } else {
      const delayMin = randomInt(2, 10);
      await queryApp(
        `UPDATE messages SET status = 'pending', error_reason = ?,
           next_attempt_at = DATE_ADD(NOW(), INTERVAL ? MINUTE) WHERE id = ?`,
        [String(err.message).slice(0, 250), delayMin, msg.id]
      );
    }
    await bumpFailures();
    logger.error({ id: msg.id, phone: phoneMasked, err: err.message }, 'send failed');
  }
}

async function maybeBatchPause() {
  const rt = settings.runtime();
  const st = await getWorkerState();
  let every = st.next_batch_pause_at;
  if (!every) {
    every = randomInt(rt.batchPauseEveryMin, rt.batchPauseEveryMax);
    await queryApp(
      'UPDATE worker_state SET next_batch_pause_at = ?, messages_since_batch_pause = 0 WHERE id = 1',
      [every]
    );
  }
  const count = (st.messages_since_batch_pause || 0) + 1;
  if (count >= every) {
    const pauseSec = randomInt(rt.batchPauseMinSec, rt.batchPauseMaxSec);
    logger.info({ pauseSec, every }, 'batch pause');
    await audit('batch_pause', `Pausing ${pauseSec}s after ${every} messages`);
    await queryApp(
      `UPDATE worker_state SET messages_since_batch_pause = 0,
         next_batch_pause_at = ? WHERE id = 1`,
      [randomInt(rt.batchPauseEveryMin, rt.batchPauseEveryMax)]
    );
    await sleep(pauseSec * 1000);
  } else {
    await queryApp(
      'UPDATE worker_state SET messages_since_batch_pause = ? WHERE id = 1',
      [count]
    );
  }
}

async function tick() {
  if (busy || stopping) return;
  busy = true;
  try {
    const rt = settings.runtime();
    const st = await getWorkerState();
    if (st.paused) return;

    if (!rt.dryRun && !isReady()) return;

    if (!isWithinSendingWindow()) {
      const now = Date.now();
      if (now - lastWindowLogAt > 5 * 60 * 1000) {
        lastWindowLogAt = now;
        logger.info(
          { window: `${rt.sendStartHour}-${rt.sendEndHour}` },
          'outside sending window — waiting'
        );
      }
      return;
    }

    const quota = await getQuotaStatus();
    if (quota.remaining <= 0) return;

    const msg = await pickNextMessage();
    if (!msg) return;

    await processOne(msg);

    // Inter-message delay
    const delay = randomInt(rt.minDelaySec, rt.maxDelaySec);
    await sleep(delay * 1000);
    await maybeBatchPause();
  } catch (err) {
    logger.error({ err: err.message }, 'worker tick error');
  } finally {
    busy = false;
  }
}

function startWorker() {
  if (running) return;
  running = true;
  stopping = false;
  logger.info({ dryRun: settings.runtime().dryRun }, 'queue worker started');
  loopTimer = setInterval(() => {
    tick().catch(() => {});
  }, 3000);
}

async function stopWorker() {
  stopping = true;
  if (loopTimer) {
    clearInterval(loopTimer);
    loopTimer = null;
  }
  // Wait for in-flight message
  const start = Date.now();
  while (busy && Date.now() - start < 25000) {
    await sleep(200);
  }
  running = false;
  logger.info('queue worker stopped');
}

function isWorkerRunning() {
  return running && !stopping;
}

module.exports = {
  startWorker,
  stopWorker,
  setPaused,
  getWorkerState,
  isWorkerRunning,
  tick,
};
