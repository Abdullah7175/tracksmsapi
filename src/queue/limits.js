'use strict';

const { config } = require('../config');
const { queryApp, withAppTransaction } = require('../db');
const { dayKey, daysBetweenKeys } = require('../utils/time');
const logger = require('../utils/logger');

async function ensureWarmupRow() {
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

async function getTodayCount(today = dayKey()) {
  const [rows] = await queryApp(
    'SELECT sent_count, limit_applied FROM daily_counters WHERE day_key = ?',
    [today]
  );
  if (!rows.length) return { sent: 0, limitApplied: 0 };
  return { sent: rows[0].sent_count, limitApplied: rows[0].limit_applied };
}

/**
 * Atomically reserve one send slot for today.
 * Returns { ok, remaining, limit, sent } — must be called BEFORE actual send.
 */
async function reserveSendSlot() {
  const today = dayKey();
  const { limit, warmupDay } = await getEffectiveDailyLimit(today);

  return withAppTransaction(async (conn) => {
    await conn.query(
      `INSERT INTO daily_counters (day_key, sent_count, limit_applied)
       VALUES (?, 0, ?)
       ON DUPLICATE KEY UPDATE limit_applied = VALUES(limit_applied)`,
      [today, limit]
    );

    const [rows] = await conn.query(
      'SELECT sent_count FROM daily_counters WHERE day_key = ? FOR UPDATE',
      [today]
    );
    const sent = rows[0].sent_count;
    if (sent >= limit) {
      return { ok: false, remaining: 0, limit, sent, warmupDay, dayKey: today };
    }

    await conn.query(
      'UPDATE daily_counters SET sent_count = sent_count + 1, limit_applied = ? WHERE day_key = ?',
      [limit, today]
    );

    const settings = require('../settings');
    // Mark warmup first day on first successful reservation of a non-dry path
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
      dayKey: today,
    };
  });
}

/** Roll back a reserved slot if send failed / skipped after reserve. */
async function releaseSendSlot(forDay = dayKey()) {
  await queryApp(
    `UPDATE daily_counters
     SET sent_count = GREATEST(0, sent_count - 1)
     WHERE day_key = ? AND sent_count > 0`,
    [forDay]
  );
}

async function getQuotaStatus() {
  const settings = require('../settings');
  const rt = settings.runtime();
  const today = dayKey();
  const { limit, warmupDay } = await getEffectiveDailyLimit(today);
  const { sent } = await getTodayCount(today);
  return {
    dayKey: today,
    sent,
    limit,
    remaining: Math.max(0, limit - sent),
    warmupDay,
    warmupEnabled: rt.warmupEnabled,
    hardCap: rt.dailyLimit,
  };
}

module.exports = {
  getWarmupDayNumber,
  limitForWarmupDay,
  getEffectiveDailyLimit,
  getTodayCount,
  reserveSendSlot,
  releaseSendSlot,
  getQuotaStatus,
};
