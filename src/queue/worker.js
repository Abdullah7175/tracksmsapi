'use strict';

const { queryApp, audit } = require('../db');
const { reserveSendSlot, releaseSendSlot, getQuotaStatus } = require('./limits');
const { isReady, pickSendAccountWithQuota } = require('../whatsapp/client');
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

function withTimeout(promise, ms, label) {
  let timer;
  return Promise.race([
    promise.finally(() => clearTimeout(timer)),
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label}_timeout_${ms}ms`)), ms);
    }),
  ]);
}

async function reclaimStuckSending() {
  const [r] = await queryApp(
    `UPDATE messages SET status = 'pending',
       error_reason = 'reclaimed_stuck_sending',
       attempts = GREATEST(0, attempts - 1)
     WHERE status = 'sending'
       AND updated_at < DATE_SUB(NOW(), INTERVAL 2 MINUTE)`
  );
  if (r.affectedRows) {
    logger.warn({ count: r.affectedRows }, 'reclaimed stuck sending messages');
  }
}

/** When Dry Run is OFF, clear dry_run on pending so LIVE actually sends. */
async function clearDryRunOnPendingIfLive() {
  const rt = settings.runtime();
  if (rt.dryRun) return;
  const [r] = await queryApp(
    `UPDATE messages SET dry_run = 0
     WHERE status IN ('pending','sending') AND dry_run = 1`
  );
  if (r.affectedRows) {
    logger.info({ count: r.affectedRows }, 'cleared dry_run flag on pending (LIVE mode)');
  }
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
  const rt = settings.runtime();
  // LIVE setting wins — old queue rows tagged dry_run must still send for real
  const simulate = Boolean(rt.dryRun);

  // Claim
  const [claim] = await queryApp(
    `UPDATE messages SET status = 'sending', attempts = attempts + 1, updated_at = NOW(),
       dry_run = ?
     WHERE id = ? AND status = 'pending'`,
    [simulate ? 1 : 0, msg.id]
  );
  if (claim.affectedRows !== 1) return;

  try {
    await processClaimed(msg, phoneMasked, simulate);
  } catch (err) {
    // Never leave row stuck in sending after unexpected errors (e.g. day_key overflow)
    await queryApp(
      `UPDATE messages SET status = 'pending', attempts = GREATEST(0, attempts - 1),
         error_reason = ? WHERE id = ? AND status = 'sending'`,
      [String(err.message || 'worker_error').slice(0, 200), msg.id]
    );
    throw err;
  }
}

async function processClaimed(msg, phoneMasked, simulate) {
  const rt = settings.runtime();
  if (await isOptedOut(msg.phone)) {
    await queryApp(
      `UPDATE messages SET status = 'skipped', error_reason = 'opted_out' WHERE id = ?`,
      [msg.id]
    );
    return;
  }

  // Dedup: recent send unless force
  if (!msg.force_send) {
    const minDays = rt.dedupDays;
    const [recent] = await queryApp(
      `SELECT id FROM messages
       WHERE phone = ? AND status = 'sent' AND id <> ?
         AND sent_at >= DATE_SUB(NOW(), INTERVAL ? DAY)
         AND (error_reason IS NULL OR error_reason <> 'dry_run_simulated')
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

  // ── Additive channel hook (default whatsapp = existing path 100% unchanged) ──
  const channelMode = String(settings.get('send_channel_mode') || 'whatsapp').toLowerCase();
  if (channelMode === 'sms' || channelMode === 'hybrid') {
    const { deliverQueuedMessage } = require('../senders/channel-router');
    return deliverQueuedMessage(msg, { phoneMasked, simulate });
  }

  const account = !simulate ? await pickSendAccountWithQuota() : null;
  if (!simulate && !account) {
    await queryApp(
      `UPDATE messages SET status = 'pending', attempts = GREATEST(0, attempts - 1),
         error_reason = 'all_wa_daily_limit' WHERE id = ?`,
      [msg.id]
    );
    logger.warn('all WhatsApp accounts at daily limit — worker idle');
    await audit('daily_limit', 'All connected WhatsApp numbers hit daily limit', { level: 'warn' });
    await sleep(60_000);
    return;
  }
  const quota = await reserveSendSlot(account ? account.id : null);
  if (!quota.ok) {
    await queryApp(
      `UPDATE messages SET status = 'pending', attempts = GREATEST(0, attempts - 1),
         error_reason = 'daily_limit_reached' WHERE id = ?`,
      [msg.id]
    );
    logger.warn({ quota }, 'daily limit reached — worker idle until tomorrow');
    await audit('daily_limit', `Daily limit ${quota.limit} reached`, { level: 'warn' });
    await sleep(60_000);
    return;
  }

  try {
    if (simulate) {
      await sleep(randomInt(500, 1500));
      await queryApp(
        `UPDATE messages SET status = 'sent', sent_at = NOW(), error_reason = 'dry_run_simulated', dry_run = 1
         WHERE id = ?`,
        [msg.id]
      );
      // Dry-run must NOT start the weekly cooldown or mark sheet "sent"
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
      logger.warn({ id: msg.id }, 'WhatsApp not ready — will retry (not pausing worker)');
      await sleep(15_000);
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
      numberId = await withTimeout(wa.getNumberId(jid), 45000, 'getNumberId');
    } catch (err) {
      logger.warn({ id: msg.id, phone: phoneMasked, err: err.message }, 'getNumberId failed');
      numberId = null;
      if (String(err.message).includes('timeout')) {
        await releaseSendSlot(quota.dayKey);
        await queryApp(
          `UPDATE messages SET status = 'pending', error_reason = ?,
             next_attempt_at = DATE_ADD(NOW(), INTERVAL 2 MINUTE) WHERE id = ?`,
          [String(err.message).slice(0, 250), msg.id]
        );
        await bumpFailures();
        return;
      }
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
    let chat = null;
    try {
      chat = await withTimeout(wa.getChatById(chatId), 30000, 'getChatById');
    } catch (_) {
      chat = null;
    }
    const typingSec = randomInt(rt.typingMinSec, rt.typingMaxSec);
    if (chat) {
      try {
        await chat.sendStateTyping();
      } catch (_) {
        /* ignore */
      }
      await sleep(typingSec * 1000);
    } else {
      await sleep(Math.min(typingSec, 2) * 1000);
    }

    await withTimeout(wa.sendMessage(chatId, msg.text), 60000, 'sendMessage');

    await queryApp(
      `UPDATE messages SET status = 'sent', sent_at = NOW(), error_reason = NULL, dry_run = 0 WHERE id = ?`,
      [msg.id]
    );
    await recordCustomerSend(msg.phone, msg.id, msg.object_imeis);
    await markSheetSent(msg.id);
    await resetFailures();
    logger.info(
      { id: msg.id, phone: phoneMasked, account: account.label, quotaSent: quota.sent },
      'message sent'
    );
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
    await reclaimStuckSending();
    await clearDryRunOnPendingIfLive();

    const st = await getWorkerState();
    if (st.paused) {
      return;
    }

    if (!rt.dryRun && !isReady()) {
      const now = Date.now();
      if (now - lastWindowLogAt > 60_000) {
        lastWindowLogAt = now;
        logger.warn('worker waiting — WhatsApp not ready');
      }
      return;
    }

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
    if (quota.remaining <= 0) {
      const now = Date.now();
      if (now - lastWindowLogAt > 5 * 60 * 1000) {
        lastWindowLogAt = now;
        logger.warn({ quota }, 'daily quota exhausted — waiting');
      }
      return;
    }

    const msg = await pickNextMessage();
    if (!msg) return;

    logger.info(
      { id: msg.id, phone: maskPhone(msg.phone), dryRun: rt.dryRun, remaining: quota.remaining },
      'worker processing message'
    );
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
  // Kick immediately, then every 3s
  tick().catch(() => {});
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
