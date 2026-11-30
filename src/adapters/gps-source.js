'use strict';

/**
 * GPS LIVE DATABASE ADAPTER (READ ONLY)
 * --------------------------------------
 * Reads offline objects from the fleet tracking MySQL database (`gs`).
 * Customer mobile numbers are stored in gs_objects.model
 * (UI label: "Transport model"), NOT in sim_number.
 *
 * Offline rule: dt_server older than OFFLINE_HOURS (default 48).
 */

const { queryGps } = require('../db');
const { config } = require('../config');
const { normalizePhone } = require('../utils/phone');
const logger = require('../utils/logger');

/**
 * Fetch active objects that have been offline longer than threshold
 * and have a usable phone in Transport model (`gs_objects.model`).
 * @returns {Promise<{objects: Array, stats: object}>}
 */
async function getOfflineObjects(options = {}) {
  const settings = require('../settings');
  const hours = options.hours ?? settings.get('offline_hours') ?? config.offlineHours;
  const seconds = Math.max(1, Math.floor(hours * 3600));

  const [rows] = await queryGps(
    `SELECT
       o.imei,
       o.name,
       o.plate_number,
       o.model AS phone_raw,
       o.vin,
       o.device,
       o.sim_number,
       o.dt_server,
       o.active,
       TIMESTAMPDIFF(SECOND, o.dt_server, UTC_TIMESTAMP()) AS offline_seconds
     FROM gs_objects o
     WHERE o.active = 'true'
       AND o.model IS NOT NULL
       AND TRIM(o.model) <> ''
       AND (
         o.dt_server IS NULL
         OR CAST(o.dt_server AS CHAR) = '0000-00-00 00:00:00'
         OR o.dt_server < DATE_SUB(UTC_TIMESTAMP(), INTERVAL ? SECOND)
       )
     ORDER BY o.dt_server ASC`,
    [seconds]
  );

  const out = [];
  let invalidPhones = 0;

  for (const r of rows) {
    const norm = normalizePhone(r.phone_raw);
    if (!norm.ok) {
      invalidPhones += 1;
      continue;
    }
    const offlineSec =
      r.offline_seconds != null
        ? Number(r.offline_seconds)
        : seconds + 1;
    out.push({
      imei: String(r.imei),
      name: r.name || r.imei,
      plate: r.plate_number || '',
      phoneRaw: String(r.phone_raw).trim(),
      phone: norm.phone,
      vin: r.vin || '',
      device: r.device || '',
      dtServer: r.dt_server,
      offlineHours: Math.round((offlineSec / 3600) * 10) / 10,
      displayName: r.plate_number
        ? `${r.name || r.imei} (${r.plate_number})`
        : r.name || r.imei,
    });
  }

  logger.info(
    { totalRows: rows.length, usable: out.length, invalidPhones, hours },
    'gps offline objects fetched'
  );

  return {
    objects: out,
    stats: {
      offlineWithModelField: rows.length,
      offlineSmsReady: out.length,
      invalidPhones,
      hours,
    },
  };
}

/** Lightweight totals for sync cache only (called during sync, not on every page refresh). */
async function getGpsInventoryCounts(options = {}) {
  const settings = require('../settings');
  const hours = options.hours ?? settings.get('offline_hours') ?? config.offlineHours;
  const seconds = Math.max(1, Math.floor(hours * 3600));

  const [[{ total }]] = await queryGps(
    `SELECT COUNT(*) AS total FROM gs_objects`
  );
  const [[{ active }]] = await queryGps(
    `SELECT COUNT(*) AS active FROM gs_objects WHERE active = 'true'`
  );
  const [[{ offline }]] = await queryGps(
    `SELECT COUNT(*) AS offline FROM gs_objects o
     WHERE o.active = 'true'
       AND (
         o.dt_server IS NULL
         OR CAST(o.dt_server AS CHAR) = '0000-00-00 00:00:00'
         OR o.dt_server < DATE_SUB(UTC_TIMESTAMP(), INTERVAL ? SECOND)
       )`,
    [seconds]
  );

  return {
    totalObjects: Number(total) || 0,
    activeObjects: Number(active) || 0,
    offlineObjects: Number(offline) || 0,
    offlineHours: hours,
  };
}

/**
 * Group offline objects by normalized customer phone.
 * One customer with N offline objects => one group.
 */
function groupByCustomer(objects) {
  const map = new Map();
  for (const obj of objects) {
    let g = map.get(obj.phone);
    if (!g) {
      g = {
        phone: obj.phone,
        phoneRaw: obj.phoneRaw,
        objects: [],
        imeis: [],
        names: [],
        oldestOfflineAt: null,
        newestOfflineAt: null,
      };
      map.set(obj.phone, g);
    }
    g.objects.push(obj);
    g.imeis.push(obj.imei);
    g.names.push(obj.displayName);
    const dt = obj.dtServer ? new Date(obj.dtServer) : null;
    if (dt && !Number.isNaN(dt.getTime())) {
      if (!g.oldestOfflineAt || dt < g.oldestOfflineAt) g.oldestOfflineAt = dt;
      if (!g.newestOfflineAt || dt > g.newestOfflineAt) g.newestOfflineAt = dt;
    }
  }
  return [...map.values()];
}

module.exports = {
  getOfflineObjects,
  getGpsInventoryCounts,
  groupByCustomer,
};
