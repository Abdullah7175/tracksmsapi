'use strict';

const { queryApp, audit } = require('../db');
const {
  getOfflineObjects,
  getGpsInventoryCounts,
  groupByCustomer,
} = require('../adapters/gps-source');
const { config } = require('../config');
const { weekKey, dayKey } = require('../utils/time');
const { buildMessageForRow } = require('../utils/templates');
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
  // Real WhatsApp only — ignore dry_run_simulated (never starts the week timer)
  const [rows] = await queryApp(
    `SELECT sent_at AS last_sent_at
     FROM messages
     WHERE phone = ?
       AND status = 'sent'
       AND dry_run = 0
       AND (error_reason IS NULL OR error_reason <> 'dry_run_simulated')
       AND sent_at IS NOT NULL
     ORDER BY sent_at DESC
     LIMIT 1`,
    [phone]
  );
  if (!rows.length) return { blocked: false, daysSince: null, lastSentAt: null };

  const last = new Date(rows[0].last_sent_at);
  const daysSince = (Date.now() - last.getTime()) / 86400000;
  if (daysSince < minDays) {
    return { blocked: true, daysSince, lastSentAt: last, minDays };
  }
  if (daysSince < rt.dedupDays) {
    return { blocked: true, daysSince, lastSentAt: last, minDays: rt.dedupDays };
  }
  return { blocked: false, daysSince, lastSentAt: last };
}

/** Remove cooldown rows that were created only by dry-run simulated sends. */
async function purgeDryRunCooldownBlocks() {
  const [r] = await queryApp(
    `DELETE cs FROM customer_sends cs
     INNER JOIN messages m ON m.id = cs.last_message_id
     WHERE m.dry_run = 1 OR m.error_reason = 'dry_run_simulated'`
  );
  const removed = r.affectedRows || 0;
  if (removed) {
    logger.warn({ removed }, 'purged customer_sends rows from dry-run simulations');
    await audit('dry_run_cooldown_purged', `Removed ${removed} dry-run cooldown rows`);
  }
  return { removed };
}

async function ensureOfflineSyncObjectsTable() {
  await queryApp(`
    CREATE TABLE IF NOT EXISTS offline_sync_objects (
      id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      week_key CHAR(10) NOT NULL,
      imei VARCHAR(32) NOT NULL,
      name VARCHAR(255) NULL,
      plate VARCHAR(64) NULL,
      phone_raw VARCHAR(80) NULL,
      phone VARCHAR(20) NULL,
      phone_status ENUM('ready','invalid_phone','no_phone') NOT NULL DEFAULT 'no_phone',
      skip_reason VARCHAR(64) NULL,
      dt_server DATETIME NULL,
      offline_hours DECIMAL(10,1) NULL,
      synced_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY uq_sync_obj_week_imei (week_key, imei),
      INDEX idx_sync_obj_status (week_key, phone_status),
      INDEX idx_sync_obj_synced (synced_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);
}

/**
 * Persist per-object offline snapshot into app DB (replaces this week's set).
 * Portal lists read this table — never live gs after sync.
 */
async function persistObjectSnapshot(week, objects) {
  await ensureOfflineSyncObjectsTable();
  // Replace this week's snapshot atomically (avoids timezone delete bugs wiping rows)
  await queryApp('DELETE FROM offline_sync_objects WHERE week_key = ?', [week]);

  const chunkSize = 80;
  for (let i = 0; i < objects.length; i += chunkSize) {
    const chunk = objects.slice(i, i + chunkSize);
    const placeholders = chunk.map(() => '(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())').join(',');
    const params = [];
    for (const obj of chunk) {
      let dt = obj.dtServer;
      if (dt && String(dt).startsWith('0000-00-00')) dt = null;
      params.push(
        week,
        obj.imei,
        obj.name,
        obj.plate || null,
        obj.phoneRaw || null, // Transport model only (may be empty)
        obj.phone || null,
        obj.phoneStatus,
        obj.skipReason
          ? obj.skipReason
          : obj.phoneSource && String(obj.phoneSource).startsWith('vin')
            ? `phone_from_${obj.phoneSource}`
            : obj.skipReason,
        dt,
        obj.offlineHours
      );
    }
    await queryApp(
      `INSERT INTO offline_sync_objects
        (week_key, imei, name, plate, phone_raw, phone, phone_status, skip_reason,
         dt_server, offline_hours, synced_at)
       VALUES ${placeholders}`,
      params
    );
  }
}

function sheetRowUnchanged(existing, next) {
  const sameDt = (a, b) => {
    const ta = a ? new Date(a).getTime() : 0;
    const tb = b ? new Date(b).getTime() : 0;
    return ta === tb;
  };
  return (
    String(existing.phone_raw || '') === String(next.phoneRaw || '') &&
    Number(existing.object_count) === next.objectCount &&
    String(existing.object_imeis || '') === next.imeis &&
    String(existing.object_names || '') === next.names &&
    sameDt(existing.oldest_offline_at, next.oldestOfflineAt) &&
    sameDt(existing.newest_offline_at, next.newestOfflineAt) &&
    Number(existing.eligible) === next.eligible &&
    String(existing.skip_reason || '') === String(next.skipReason || '') &&
    String(existing.status) === next.status
  );
}

/**
 * Sync weekly offline sheet from live GPS DB into app DB.
 * - Same data on re-sync: no customer-row rewrite
 * - New offline customers: inserted
 * - Already queued/sent this week: never reopened / never re-SMS
 */
async function syncOfflineSheet(options = {}) {
  // Old dry-run runs wrote customer_sends and left sheet as cooldown_* — clear before rebuild
  await purgeDryRunCooldownBlocks();

  const wk = options.weekKey || weekKey();
  const inventory = await getGpsInventoryCounts({ hours: options.hours });
  const {
    objects: allOffline,
    ready,
    stats: offlineStats,
  } = await getOfflineObjects({ hours: options.hours });

  await persistObjectSnapshot(wk, allOffline);

  const groups = groupByCustomer(ready);

  let inserted = 0;
  let updated = 0;
  let unchanged = 0;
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
      `SELECT id, status, queued_message_id, phone_raw, object_count, object_imeis,
              object_names, oldest_offline_at, newest_offline_at, eligible, skip_reason
       FROM offline_sheet WHERE week_key = ? AND phone = ?`,
      [wk, g.phone]
    );

    if (existing.length) {
      const row = existing[0];
      // Never reopen already queued/sent — those customers already got (or will get) SMS this week
      if (['queued', 'sent'].includes(row.status)) {
        const nextLocked = {
          phoneRaw: g.phoneRaw,
          objectCount: g.objects.length,
          imeis,
          names,
          oldestOfflineAt: g.oldestOfflineAt,
          newestOfflineAt: g.newestOfflineAt,
          eligible: row.eligible,
          skipReason: row.skip_reason,
          status: row.status,
        };
        if (
          sheetRowUnchanged(
            { ...row, status: row.status },
            nextLocked
          )
        ) {
          unchanged += 1;
        } else {
          await queryApp(
            `UPDATE offline_sheet SET
               phone_raw = ?, object_count = ?, object_imeis = ?, object_names = ?,
               oldest_offline_at = ?, newest_offline_at = ?, synced_at = NOW()
             WHERE id = ?`,
            [
              g.phoneRaw,
              g.objects.length,
              imeis,
              names,
              g.oldestOfflineAt,
              g.newestOfflineAt,
              row.id,
            ]
          );
          updated += 1;
        }
        continue;
      }

      const next = {
        phoneRaw: g.phoneRaw,
        objectCount: g.objects.length,
        imeis,
        names,
        oldestOfflineAt: g.oldestOfflineAt,
        newestOfflineAt: g.newestOfflineAt,
        eligible,
        skipReason,
        status,
      };
      if (sheetRowUnchanged(row, next)) {
        unchanged += 1;
        continue;
      }

      await queryApp(
        `UPDATE offline_sheet SET
           phone_raw = ?, object_count = ?, object_imeis = ?, object_names = ?,
           oldest_offline_at = ?, newest_offline_at = ?,
           eligible = ?, skip_reason = ?, status = ?, synced_at = NOW()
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
          status,
          row.id,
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

  // Drop open sheet rows for phones that no longer have any non-Rem offline objects
  // (keeps queued/sent history for the week).
  const activePhones = groups.map((g) => g.phone);
  let removedSheet = 0;
  if (activePhones.length) {
    const [del] = await queryApp(
      `DELETE FROM offline_sheet
       WHERE week_key = ? AND status IN ('open','blocked','skipped')
         AND phone NOT IN (${activePhones.map(() => '?').join(',')})`,
      [wk, ...activePhones]
    );
    removedSheet = del.affectedRows || 0;
  } else {
    const [del] = await queryApp(
      `DELETE FROM offline_sheet
       WHERE week_key = ? AND status IN ('open','blocked','skipped')`,
      [wk]
    );
    removedSheet = del.affectedRows || 0;
  }

  // Also strip any leftover Rem-named rows from object snapshot (safety)
  try {
    await queryApp(
      `DELETE FROM offline_sync_objects
       WHERE week_key = ?
         AND name REGEXP '(^|[^A-Za-z0-9])[Rr][Ee][Mm]([^A-Za-z0-9]|$)'`,
      [wk]
    );
  } catch (_) {}

  await audit('sheet_sync', `Synced offline sheet ${wk}`, {
    meta: {
      weekKey: wk,
      customers: groups.length,
      objectsSmsReady: ready.length,
      invalidPhones: offlineStats.invalidPhones,
      skippedRem: offlineStats.skippedRem,
      inventory,
      inserted,
      updated,
      unchanged,
      blocked,
      removedSheet,
    },
  });

  // Cache snapshot counts in app DB so dashboard never needs live gs counts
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
        ready.length,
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
      smsReady: ready.length,
      offlineAll: inventory.offlineObjects,
      total: inventory.totalObjects,
      inserted,
      updated,
      unchanged,
      blocked,
    },
    'offline sheet synced'
  );

  return {
    weekKey: wk,
    customers: groups.length,
    objects: ready.length,
    totalObjects: inventory.totalObjects,
    offlineObjects: inventory.offlineObjects,
    invalidPhones: offlineStats.invalidPhones,
    skippedRem: offlineStats.skippedRem || 0,
    inserted,
    updated,
    unchanged,
    blocked,
    removedSheet,
  };
}

function searchDigits(q) {
  return String(q || '').replace(/\D/g, '');
}

async function listSyncObjects(
  week = weekKey(),
  { limit = 100, offset = 0, filter = 'ready', q = '' } = {}
) {
  await ensureOfflineSyncObjectsTable();
  const params = [week];
  let where = 'week_key = ?';
  if (filter === 'ready') {
    where += " AND phone_status = 'ready'";
  } else if (filter === 'invalid' || filter === 'invalid_phone') {
    where += " AND phone_status = 'invalid_phone'";
  } else if (filter === 'no_phone') {
    where += " AND phone_status = 'no_phone'";
  } else if (filter === 'skipped') {
    where += " AND phone_status IN ('invalid_phone','no_phone')";
  }

  const term = String(q || '').trim();
  if (term) {
    const like = `%${term}%`;
    const digits = searchDigits(term);
    where += ` AND (
      imei LIKE ? OR name LIKE ? OR plate LIKE ? OR phone_raw LIKE ? OR phone LIKE ?
      OR skip_reason LIKE ?
      ${digits ? 'OR phone_raw LIKE ? OR phone LIKE ? OR REPLACE(phone_raw,\'-\',\'\') LIKE ?' : ''}
    )`;
    params.push(like, like, like, like, like, like);
    if (digits) {
      const dLike = `%${digits}%`;
      params.push(dLike, dLike, dLike);
    }
  }

  const [[{ total }]] = await queryApp(
    `SELECT COUNT(*) AS total FROM offline_sync_objects WHERE ${where}`,
    params
  );
  const [rows] = await queryApp(
    `SELECT * FROM offline_sync_objects WHERE ${where}
     ORDER BY dt_server ASC, imei ASC
     LIMIT ? OFFSET ?`,
    [...params, limit, offset]
  );

  const [counts] = await queryApp(
    `SELECT phone_status, COUNT(*) AS c FROM offline_sync_objects WHERE week_key = ? GROUP BY phone_status`,
    [week]
  );
  const byStatus = { ready: 0, invalid_phone: 0, no_phone: 0 };
  for (const r of counts) byStatus[r.phone_status] = r.c;

  return { weekKey: week, filter, q: term || null, total, rows, byStatus };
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

      // Already sent this campaign week (real WhatsApp only — dry_run does not count)
      const [sentWeek] = await queryApp(
        `SELECT id FROM messages
         WHERE phone = ? AND campaign_week = ? AND status = 'sent'
           AND dry_run = 0
           AND (error_reason IS NULL OR error_reason <> 'dry_run_simulated')
         LIMIT 1`,
        [row.phone, wk]
      );
      if (sentWeek.length) {
        await queryApp(
          `UPDATE offline_sheet SET status = 'sent', eligible = 0, skip_reason = 'already_sent_week',
             queued_message_id = ? WHERE id = ?`,
          [sentWeek[0].id, row.id]
        );
        results.skipped += 1;
        continue;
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

      const built = await buildMessageForRow(row);

      const [ins] = await queryApp(
        `INSERT INTO messages
          (phone, text, reference, object_imeis, object_names, status, force_send,
           dry_run, template_id, campaign_week, dedup_key)
         VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?)`,
        [
          row.phone,
          built.text,
          `sheet:${wk}:${row.phone}`,
          row.object_imeis,
          row.object_names,
          force ? 1 : 0,
          require('../settings').runtime().dryRun ? 1 : 0,
          built.template.id,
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

/**
 * Manual admin send to one customer (bypasses cooldown / already-sent).
 * live=true → send WhatsApp immediately even if Dry Run is on.
 */
async function manualSendToCustomer(options = {}) {
  const wk = options.weekKey || weekKey();
  const live = Boolean(options.live);
  let row = null;

  if (options.sheetId) {
    const [rows] = await queryApp('SELECT * FROM offline_sheet WHERE id = ? LIMIT 1', [
      options.sheetId,
    ]);
    row = rows[0] || null;
  } else if (options.phone) {
    const { normalizePhone } = require('../utils/phone');
    const norm = normalizePhone(options.phone);
    if (!norm.ok) {
      const err = new Error(norm.error || 'invalid_phone');
      err.status = 400;
      throw err;
    }
    const [rows] = await queryApp(
      'SELECT * FROM offline_sheet WHERE week_key = ? AND phone = ? LIMIT 1',
      [wk, norm.phone]
    );
    row = rows[0] || null;
    if (!row) {
      // Allow manual send even without a sheet row
      row = {
        phone: norm.phone,
        phone_raw: options.phone,
        object_imeis: options.objectImeis || '',
        object_names: options.objectNames || options.objects || 'your vehicle',
        oldest_offline_at: null,
      };
    }
  }

  if (!row) {
    const err = new Error('customer_not_found');
    err.status = 404;
    throw err;
  }

  const built = await buildMessageForRow(row);

  if (!live) {
    await audit('manual_send_preview', `Preview manual message for ${maskPhone(row.phone)}`, {
      meta: { template: built.template.name, lang: built.lang },
    });
    return {
      ok: true,
      mode: 'preview',
      phone: row.phone,
      text: built.text,
      template: built.template.name,
      lang: built.lang,
      hint: 'Pass live:true to send now (bypasses cooldown / already-sent).',
    };
  }

  const { isReady, getClient } = require('../whatsapp/client');
  const { toWhatsAppId } = require('../utils/phone');
  if (!isReady()) {
    const err = new Error('whatsapp_not_ready');
    err.status = 409;
    throw err;
  }
  const wa = getClient();
  if (!wa) {
    const err = new Error('whatsapp_no_client');
    err.status = 409;
    throw err;
  }

  const jid = toWhatsAppId(row.phone);
  let numberId = null;
  try {
    numberId = await wa.getNumberId(jid);
  } catch (_) {
    numberId = null;
  }
  if (!numberId) {
    const err = new Error('not_on_whatsapp');
    err.status = 400;
    throw err;
  }

  const chatId = numberId._serialized || jid;
  await wa.sendMessage(chatId, built.text);

  const [ins] = await queryApp(
    `INSERT INTO messages
      (phone, text, reference, object_imeis, object_names, status, force_send,
       dry_run, template_id, campaign_week, dedup_key, sent_at)
     VALUES (?, ?, ?, ?, ?, 'sent', 1, 0, ?, ?, ?, NOW())`,
    [
      row.phone,
      built.text,
      `manual:${wk}:${row.phone}:${Date.now()}`,
      row.object_imeis || null,
      row.object_names || null,
      built.template.id,
      wk,
      `manual:${row.phone}`,
    ]
  );

  if (row.id) {
    await queryApp(
      `UPDATE offline_sheet SET status = 'sent', queued_message_id = ?, skip_reason = 'manual_send'
       WHERE id = ?`,
      [ins.insertId, row.id]
    );
  }

  await queryApp(
    `INSERT INTO customer_sends (phone, last_sent_at, last_message_id, object_imeis)
     VALUES (?, NOW(), ?, ?)
     ON DUPLICATE KEY UPDATE last_sent_at = NOW(), last_message_id = VALUES(last_message_id),
       object_imeis = VALUES(object_imeis)`,
    [row.phone, ins.insertId, row.object_imeis || null]
  );

  await audit('manual_send_live', `Manual WhatsApp sent to ${maskPhone(row.phone)}`, {
    meta: { messageId: ins.insertId, template: built.template.name, lang: built.lang },
  });

  return {
    ok: true,
    mode: 'live',
    phone: row.phone,
    messageId: ins.insertId,
    text: built.text,
    template: built.template.name,
    lang: built.lang,
  };
}

async function listSheet(week = weekKey(), { limit = 100, offset = 0, status, q = '' } = {}) {
  const params = [week];
  let where = 'week_key = ?';
  if (status) {
    where += ' AND status = ?';
    params.push(status);
  }
  const term = String(q || '').trim();
  if (term) {
    const like = `%${term}%`;
    const digits = searchDigits(term);
    where += ` AND (
      phone LIKE ? OR phone_raw LIKE ? OR object_names LIKE ? OR object_imeis LIKE ?
      OR skip_reason LIKE ? OR status LIKE ?
      ${digits ? 'OR phone LIKE ? OR phone_raw LIKE ? OR object_imeis LIKE ?' : ''}
    )`;
    params.push(like, like, like, like, like, like);
    if (digits) {
      const dLike = `%${digits}%`;
      params.push(dLike, dLike, dLike);
    }
  }
  const [[{ total }]] = await queryApp(
    `SELECT COUNT(*) AS total FROM offline_sheet WHERE ${where}`,
    params
  );
  const [rows] = await queryApp(
    `SELECT * FROM offline_sheet WHERE ${where}
     ORDER BY oldest_offline_at ASC LIMIT ? OFFSET ?`,
    [...params, limit, offset]
  );
  return { weekKey: week, q: term || null, total, rows };
}

/**
 * Wipe synced campaign snapshot + unfinished queue only.
 * Keeps: sent message logs, customer_sends, opt_outs, settings, templates, WA, users, audit.
 */
async function clearSyncedCampaignData({ reason = 'settings_flash' } = {}) {
  const worker = require('../queue/worker');
  await worker.setPaused(true, 'synced_data_cleared');
  await purgeDryRunCooldownBlocks();

  const count = async (sql, params = []) => {
    const [rows] = await queryApp(sql, params);
    return Number(rows[0]?.c || 0);
  };

  const before = {
    offlineObjects: await count('SELECT COUNT(*) AS c FROM offline_sync_objects'),
    sheetRows: await count('SELECT COUNT(*) AS c FROM offline_sheet'),
    pendingQueue: await count(
      `SELECT COUNT(*) AS c FROM messages WHERE status IN ('pending','sending','failed','skipped','cancelled')`
    ),
    sentKept: await count(`SELECT COUNT(*) AS c FROM messages WHERE status = 'sent'`),
  };

  const [delObj] = await queryApp('DELETE FROM offline_sync_objects');
  const [delSheet] = await queryApp('DELETE FROM offline_sheet');
  const [delQueue] = await queryApp(
    `DELETE FROM messages
     WHERE status IN ('pending','sending','failed','skipped','cancelled')`
  );

  try {
    await queryApp('INSERT IGNORE INTO sync_meta (id) VALUES (1)');
    await queryApp(
      `UPDATE sync_meta SET
         last_sync_at = NULL,
         week_key = NULL,
         gps_objects = NULL,
         gps_offline = NULL,
         gps_offline_sms_ready = NULL,
         invalid_phones = NULL,
         customers = NULL,
         inserted = NULL,
         updated = NULL,
         blocked = NULL,
         note = 'flashed',
         updated_at = NOW()
       WHERE id = 1`
    );
  } catch (err) {
    logger.warn({ err: err.message }, 'sync_meta reset failed');
  }

  const deleted = {
    offlineObjects: delObj.affectedRows || 0,
    sheetRows: delSheet.affectedRows || 0,
    queueMessages: delQueue.affectedRows || 0,
  };

  await audit(
    'synced_data_cleared',
    `Flashed sync snapshot + unfinished queue (${reason})`,
    { meta: { before, deleted, kept: { sentMessages: before.sentKept } } }
  );
  logger.warn({ before, deleted }, 'synced campaign data cleared');

  return {
    ok: true,
    paused: true,
    before,
    deleted,
    kept: {
      sentMessages: before.sentKept,
      note: 'Kept sent logs, customer_sends, opt-outs, settings, templates, WhatsApp, users, audit logs',
    },
  };
}

module.exports = {
  isOptedOut,
  customerCooldown,
  purgeDryRunCooldownBlocks,
  syncOfflineSheet,
  queueEligibleFromSheet,
  manualSendToCustomer,
  listSheet,
  listSyncObjects,
  clearSyncedCampaignData,
  dayKey,
  weekKey,
};
