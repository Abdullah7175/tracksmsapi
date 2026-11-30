'use strict';

const { queryApp, audit } = require('../db');
const {
  getOfflineObjects,
  getGpsInventoryCounts,
  groupByCustomer,
} = require('../adapters/gps-source');
const { config } = require('../config');
const { weekKey, dayKey, formatDisplayDt } = require('../utils/time');
const {
  pickTemplate,
  renderTemplate,
  appendFooter,
  formatObjectsList,
} = require('../utils/templates');
const { maskPhone } = require('../utils/mask');
const logger = require('../utils/logger');

async function isOptedOut(phone) {
  const [rows] = await queryApp('SELECT id FROM opt_outs WHERE phone = ? LIMIT 1', [phone]);
  return rows.length > 0;
}

/**
 * Check if customer was messaged within DEDUP_DAYS (or MIN_RESEND_DAYS floor).
 * Returns { blocked, daysSince, lastSentAt }
 */
async function customerCooldown(phone) {
  const settings = require('../settings');
  const rt = settings.runtime();
  const minDays = Math.min(rt.dedupDays, Math.max(rt.minResendDays, 1));
  const [rows] = await queryApp(
    'SELECT last_sent_at FROM customer_sends WHERE phone = ? LIMIT 1',
    [phone]
  );
  if (!rows.length) return { blocked: false, daysSince: null, lastSentAt: null };

  const last = new Date(rows[0].last_sent_at);
  const daysSince = (Date.now() - last.getTime()) / 86400000;
  if (daysSince < minDays) {
    return { blocked: true, daysSince, lastSentAt: last, minDays };
  }
  // Also honor full dedup window
  if (daysSince < rt.dedupDays) {
    return { blocked: true, daysSince, lastSentAt: last, minDays: rt.dedupDays };
  }
  return { blocked: false, daysSince, lastSentAt: last };
}

/**
 * Sync weekly offline sheet from live GPS DB.
 * Adds newly offline objects; respects same-customer cooldown.
 */
async function syncOfflineSheet(options = {}) {
  const wk = options.weekKey || weekKey();
  const inventory = await getGpsInventoryCounts({ hours: options.hours });
  const { objects, stats: offlineStats } = await getOfflineObjects({ hours: options.hours });
  const groups = groupByCustomer(objects);

  let inserted = 0;
  let updated = 0;
  let blocked = 0;

  for (const g of groups) {
    const opted = await isOptedOut(g.phone);
    const cool = await customerCooldown(g.phone);
    let eligible = 1;
    let skipReason = null;
    let status = 'open';

    if (opted) {
      eligible = 0;
      skipReason = 'opted_out';
      status = 'blocked';
      blocked += 1;
    } else if (cool.blocked) {
      eligible = 0;
      skipReason = `cooldown_${Math.floor(cool.daysSince)}d`;
      status = 'blocked';
      blocked += 1;
    }

    const imeis = g.imeis.join(',');
    const names = g.names.join('|');

    const [existing] = await queryApp(
      'SELECT id, status, queued_message_id FROM offline_sheet WHERE week_key = ? AND phone = ?',
      [wk, g.phone]
    );

    if (existing.length) {
      // Do not reopen already queued/sent rows; still refresh object lists
      const keepStatus = ['queued', 'sent'].includes(existing[0].status)
        ? existing[0].status
        : status;
      await queryApp(
        `UPDATE offline_sheet SET
           phone_raw = ?, object_count = ?, object_imeis = ?, object_names = ?,
           oldest_offline_at = ?, newest_offline_at = ?,
           eligible = IF(status IN ('queued','sent'), eligible, ?),
           skip_reason = IF(status IN ('queued','sent'), skip_reason, ?),
           status = ?, synced_at = NOW()
         WHERE id = ?`,
        [
          g.phoneRaw,
          g.objects.length,
          imeis,
          names,
          g.oldestOfflineAt,
          g.newestOfflineAt,
          eligible,
          skipReason,
          keepStatus,
          existing[0].id,
        ]
      );
      updated += 1;
    } else {
      await queryApp(
        `INSERT INTO offline_sheet
          (week_key, phone, phone_raw, object_count, object_imeis, object_names,
           oldest_offline_at, newest_offline_at, eligible, skip_reason, status, synced_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())`,
        [
          wk,
          g.phone,
          g.phoneRaw,
          g.objects.length,
          imeis,
          names,
          g.oldestOfflineAt,
          g.newestOfflineAt,
          eligible,
          skipReason,
          status,
        ]
      );
      inserted += 1;
    }
  }

  await audit('sheet_sync', `Synced offline sheet ${wk}`, {
    meta: {
      weekKey: wk,
      customers: groups.length,
      objectsSmsReady: objects.length,
      invalidPhones: offlineStats.invalidPhones,
      inventory,
      inserted,
      updated,
      blocked,
    },
  });

  // Cache snapshot in app DB so dashboard never needs live gs counts
  try {
    await queryApp(`
      CREATE TABLE IF NOT EXISTS sync_meta (
        id TINYINT UNSIGNED NOT NULL PRIMARY KEY DEFAULT 1,
        last_sync_at DATETIME NULL,
        week_key CHAR(10) NULL,
        gps_objects INT UNSIGNED NULL,
        gps_offline INT UNSIGNED NULL,
        customers INT UNSIGNED NULL,
        inserted INT UNSIGNED NULL,
        updated INT UNSIGNED NULL,
        blocked INT UNSIGNED NULL,
        note VARCHAR(255) NULL,
        updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    `);
    // Ensure extra columns for clearer stats (ignore if already exist)
    try {
      await queryApp('ALTER TABLE sync_meta ADD COLUMN gps_offline_sms_ready INT UNSIGNED NULL');
    } catch (_) {}
    try {
      await queryApp('ALTER TABLE sync_meta ADD COLUMN invalid_phones INT UNSIGNED NULL');
    } catch (_) {}

    await queryApp(
      `INSERT INTO sync_meta
        (id, last_sync_at, week_key, gps_objects, gps_offline, gps_offline_sms_ready,
         invalid_phones, customers, inserted, updated, blocked, note)
       VALUES (1, NOW(), ?, ?, ?, ?, ?, ?, ?, ?, ?, 'sheet sync')
       ON DUPLICATE KEY UPDATE
         last_sync_at = VALUES(last_sync_at),
         week_key = VALUES(week_key),
         gps_objects = VALUES(gps_objects),
         gps_offline = VALUES(gps_offline),
         gps_offline_sms_ready = VALUES(gps_offline_sms_ready),
         invalid_phones = VALUES(invalid_phones),
         customers = VALUES(customers),
         inserted = VALUES(inserted),
         updated = VALUES(updated),
         blocked = VALUES(blocked),
         note = VALUES(note)`,
      [
        wk,
        inventory.totalObjects,
        inventory.offlineObjects,
        objects.length,
        offlineStats.invalidPhones,
        groups.length,
        inserted,
        updated,
        blocked,
      ]
    );
  } catch (err) {
    logger.warn({ err: err.message }, 'sync_meta update failed');
  }

  logger.info(
    {
      wk,
      customers: groups.length,
      smsReady: objects.length,
      offlineAll: inventory.offlineObjects,
      total: inventory.totalObjects,
      inserted,
      updated,
      blocked,
    },
    'offline sheet synced'
  );

  return {
    weekKey: wk,
    customers: groups.length,
    objects: objects.length,
    totalObjects: inventory.totalObjects,
    offlineObjects: inventory.offlineObjects,
    invalidPhones: offlineStats.invalidPhones,
    inserted,
    updated,
    blocked,
  };
}

/**
 * Queue eligible sheet rows as messages (one message per customer).
 * Respects daily remaining quota optionally via limit param.
 */
async function queueEligibleFromSheet(options = {}) {
  const wk = options.weekKey || weekKey();
  const limit = options.limit || 1000;
  const force = Boolean(options.force);

  const [rows] = await queryApp(
    `SELECT * FROM offline_sheet
     WHERE week_key = ? AND eligible = 1 AND status = 'open'
     ORDER BY oldest_offline_at ASC
     LIMIT ?`,
    [wk, limit]
  );

  const results = { queued: 0, skipped: 0, errors: [] };

  for (const row of rows) {
    try {
      if (!force) {
        const cool = await customerCooldown(row.phone);
        if (cool.blocked) {
          await queryApp(
            `UPDATE offline_sheet SET eligible = 0, status = 'blocked', skip_reason = ? WHERE id = ?`,
            [`cooldown_${Math.floor(cool.daysSince)}d`, row.id]
          );
          results.skipped += 1;
          continue;
        }
        if (await isOptedOut(row.phone)) {
          await queryApp(
            `UPDATE offline_sheet SET eligible = 0, status = 'blocked', skip_reason = 'opted_out' WHERE id = ?`,
            [row.id]
          );
          results.skipped += 1;
          continue;
        }
      }

      // Dedup pending queue for same phone
      const [pending] = await queryApp(
        `SELECT id FROM messages
         WHERE phone = ? AND status IN ('pending','sending')
         LIMIT 1`,
        [row.phone]
      );
      if (pending.length) {
        await queryApp(
          `UPDATE offline_sheet SET status = 'queued', queued_message_id = ? WHERE id = ?`,
          [pending[0].id, row.id]
        );
        results.skipped += 1;
        continue;
      }

      const tpl = await pickTemplate();
      const names = String(row.object_names || '').split('|').filter(Boolean);
      const since = formatDisplayDt(row.oldest_offline_at);
      const body = appendFooter(
        renderTemplate(tpl.body, {
          objects: formatObjectsList(names),
          name: names[0] || 'Customer',
          object: names[0] || '',
          since,
          count: String(names.length),
        })
      );

      const [ins] = await queryApp(
        `INSERT INTO messages
          (phone, text, reference, object_imeis, object_names, status, force_send,
           dry_run, template_id, campaign_week, dedup_key)
         VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?)`,
        [
          row.phone,
          body,
          `sheet:${wk}:${row.phone}`,
          row.object_imeis,
          row.object_names,
          force ? 1 : 0,
          require('../settings').runtime().dryRun ? 1 : 0,
          tpl.id,
          wk,
          `cust:${row.phone}`,
        ]
      );

      await queryApp(
        `UPDATE offline_sheet SET status = 'queued', queued_message_id = ? WHERE id = ?`,
        [ins.insertId, row.id]
      );
      results.queued += 1;
    } catch (err) {
      results.errors.push({ phone: maskPhone(row.phone), error: err.message });
    }
  }

  await audit('sheet_queue', `Queued ${results.queued} from sheet ${wk}`, {
    meta: results,
  });

  return { weekKey: wk, ...results };
}

async function listSheet(week = weekKey(), { limit = 100, offset = 0, status } = {}) {
  const params = [week];
  let sql = 'SELECT * FROM offline_sheet WHERE week_key = ?';
  if (status) {
    sql += ' AND status = ?';
    params.push(status);
  }
  sql += ' ORDER BY oldest_offline_at ASC LIMIT ? OFFSET ?';
  params.push(limit, offset);
  const [rows] = await queryApp(sql, params);
  const [[{ total }]] = await queryApp(
    `SELECT COUNT(*) AS total FROM offline_sheet WHERE week_key = ?${status ? ' AND status = ?' : ''}`,
    status ? [week, status] : [week]
  );
  return { weekKey: week, total, rows };
}

module.exports = {
  isOptedOut,
  customerCooldown,
  syncOfflineSheet,
  queueEligibleFromSheet,
  listSheet,
  dayKey,
  weekKey,
};
