'use strict';

const { queryApp, withAppTransaction } = require('../db');
const { dayKey, daysBetweenKeys } = require('../utils/time');
const logger = require('../utils/logger');

let countersSchemaReady = false;

/** Per-WA keys are like 2026-11-30#wa#1 — CHAR(10) was too short and blocked all LIVE sends. */
async function ensureDailyCountersSchema() {
  if (countersSchemaReady) return;
  try {
    await queryApp(
      `ALTER TABLE daily_counters
       MODIFY COLUMN day_key VARCHAR(32) NOT NULL
       COMMENT 'YYYY-MM-DD or YYYY-MM-DD#wa#<id>'`
    );
  } catch (err) {
    logger.warn({ err: err.message }, 'daily_counters day_key alter skipped');
  }
  countersSchemaReady = true;
}

async function ensureWarmupRow() {
  await ensureDailyCountersSchema();
  await queryApp('INSERT IGNORE INTO warmup_state (id, first_send_day) VALUES (1, NULL)');
}

async function getWarmupDayNumber(today = dayKey()) {
  await ensureWarmupRow();
  const [rows] = await queryApp('SELECT first_send_day FROM warmup_state WHERE id = 1');
  const first = rows[0]?.first_send_day;
  if (!first) return 1;
  const diff = daysBetweenKeys(first, today);
  return Math.max(1, diff + 1);
}

function limitForWarmupDay(dayNum) {
  const settings = require('../settings');
  const rt = settings.runtime();
  if (!rt.warmupEnabled) return rt.dailyLimit;
  if (dayNum <= 1) return rt.warmup[1];
  if (dayNum === 2) return rt.warmup[2];
  if (dayNum === 3) return rt.warmup[3];
  if (dayNum === 4) return rt.warmup[4];
  return rt.dailyLimit;
}

async function getEffectiveDailyLimit(today = dayKey()) {
  const settings = require('../settings');
  const dayNum = await getWarmupDayNumber(today);
  const hard = settings.runtime().dailyLimit;
  return {
    dayKey: today,
    warmupDay: dayNum,
    limit: Math.min(limitForWarmupDay(dayNum), hard),
  };
}

/** Counter key: shared day, or per WhatsApp account. */
function counterKey(today, waAccountId) {
  const settings = require('../settings');
  if (settings.runtime().dailyLimitPerWhatsapp && waAccountId) {
    return `${today}#wa#${waAccountId}`;
  }
  return today;
}

async function getTodayCount(key) {
  const [rows] = await queryApp(
    'SELECT sent_count, limit_applied FROM daily_counters WHERE day_key = ?',
    [key]
  );
  if (!rows.length) return { sent: 0, limitApplied: 0 };
  return { sent: rows[0].sent_count, limitApplied: rows[0].limit_applied };
}

/**
 * Atomically reserve one send slot.
 * @param {number|null} waAccountId
 */
async function reserveSendSlot(waAccountId = null) {
  await ensureDailyCountersSchema();
  const today = dayKey();
  const key = counterKey(today, waAccountId);
  const { limit, warmupDay } = await getEffectiveDailyLimit(today);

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
      return {
        ok: false,
        remaining: 0,
        limit,
        sent,
        warmupDay,
        dayKey: key,
        waAccountId: waAccountId || null,
      };
    }

    await conn.query(
      'UPDATE daily_counters SET sent_count = sent_count + 1, limit_applied = ? WHERE day_key = ?',
      [limit, key]
    );

    const settings = require('../settings');
    const [w] = await conn.query('SELECT first_send_day FROM warmup_state WHERE id = 1 FOR UPDATE');
    if (!w[0]?.first_send_day && !settings.runtime().dryRun) {
      await conn.query('UPDATE warmup_state SET first_send_day = ? WHERE id = 1', [today]);
    }

    return {
      ok: true,
      remaining: limit - sent - 1,
      limit,
      sent: sent + 1,
      warmupDay,
      dayKey: key,
      waAccountId: waAccountId || null,
    };
  });
}

async function releaseSendSlot(forKey = dayKey()) {
  await queryApp(
    `UPDATE daily_counters
     SET sent_count = GREATEST(0, sent_count - 1)
     WHERE day_key = ? AND sent_count > 0`,
    [forKey]
  );
}

async function getQuotaStatus() {
  const settings = require('../settings');
  const { listReadyAccounts } = require('../whatsapp/client');
  const rt = settings.runtime();
  const today = dayKey();
  const { limit, warmupDay } = await getEffectiveDailyLimit(today);
  const ready = listReadyAccounts();

  if (rt.dailyLimitPerWhatsapp && ready.length) {
    const accounts = [];
    let sentTotal = 0;
    let remainingTotal = 0;
    for (const a of ready) {
      const key = counterKey(today, a.id);
      const { sent } = await getTodayCount(key);
      const remaining = Math.max(0, limit - sent);
      sentTotal += sent;
      remainingTotal += remaining;
      accounts.push({
        id: a.id,
        label: a.label,
        sent,
        limit,
        remaining,
      });
    }
    return {
      dayKey: today,
      mode: 'per_whatsapp',
      sent: sentTotal,
      limit: limit * ready.length,
      remaining: remainingTotal,
      perAccountLimit: limit,
      accounts,
      warmupDay,
      warmupEnabled: rt.warmupEnabled,
      hardCap: rt.dailyLimit,
    };
  }

  const { sent } = await getTodayCount(today);
  return {
    dayKey: today,
    mode: 'global',
    sent,
    limit,
    remaining: Math.max(0, limit - sent),
    warmupDay,
    warmupEnabled: rt.warmupEnabled,
    hardCap: rt.dailyLimit,
  };
}

module.exports = {
  ensureDailyCountersSchema,
  getWarmupDayNumber,
  limitForWarmupDay,
  getEffectiveDailyLimit,
  getTodayCount,
  reserveSendSlot,
  releaseSendSlot,
  getQuotaStatus,
  counterKey,
};
