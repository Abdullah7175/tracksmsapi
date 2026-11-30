'use strict';

/**
 * GPS LIVE DATABASE ADAPTER (READ ONLY)
 * --------------------------------------
 * Reads offline objects from the fleet tracking MySQL database (`gs`).
 * Customer mobile numbers are stored in gs_objects.model
 * (UI label: "Transport model"), NOT in sim_number.
 *
 * Offline rule: dt_server older than OFFLINE_HOURS (default 48).
 * Live queries run only during sheet sync — portal reads the app DB cache.
 */

const { queryGps } = require('../db');
const { config } = require('../config');
const { normalizePhone } = require('../utils/phone');
const logger = require('../utils/logger');

/**
 * Skip removed/old trackers named with whole-word "Rem"
 * e.g. "Rem (KU-8374)", "T.L Rem (C-0445)", "( Rem )".
 * Does NOT skip names where "rem" is only part of another word (Premium, Remote…).
 */
function isRemovedTrackerName(name) {
  return /(^|[^A-Za-z0-9])Rem([^A-Za-z0-9]|$)/i.test(String(name || ''));
}

/** SQL fragment: exclude Rem whole-word names (MariaDB REGEXP). */
const SQL_NOT_REM_NAME =
  "AND NOT (o.name REGEXP '(^|[^A-Za-z0-9])[Rr][Ee][Mm]([^A-Za-z0-9]|$)')";

/**
 * Transport model column = gs_objects.model only (never show VIN there).
 * Phone resolve order: model → embedded mobile in model → embedded in VIN.
 * Device SIM is NOT used (not the customer WhatsApp number).
 */
function resolvePhoneFields(r) {
  const model = r.phone_raw != null ? String(r.phone_raw).trim() : '';
  const vin = r.vin != null ? String(r.vin).trim() : '';

  function tryRaw(raw, source) {
    if (!raw) return null;
    const direct = normalizePhone(raw);
    if (direct.ok) {
      return { phone: direct.phone, phoneStatus: 'ready', skipReason: null, phoneSource: source };
    }
    const m = String(raw).match(/(?:\+?92|0)?3\d{9}/);
    if (m) {
      const embedded = normalizePhone(m[0]);
      if (embedded.ok) {
        return {
          phone: embedded.phone,
          phoneStatus: 'ready',
          skipReason: null,
          phoneSource: `${source}_embedded`,
        };
      }
    }
    return {
      phone: null,
      phoneStatus: 'invalid_phone',
      skipReason: direct.error || 'invalid_phone',
      phoneSource: source,
    };
  }

  // 1) Transport model
  if (model) {
    const fromModel = tryRaw(model, 'model');
    if (fromModel.phoneStatus === 'ready') {
      return { phoneRaw: model, ...fromModel };
    }
    // model present but invalid — still try VIN before giving up
    const fromVin = tryRaw(vin, 'vin');
    if (fromVin && fromVin.phoneStatus === 'ready') {
      return { phoneRaw: model, ...fromVin };
    }
    return {
      phoneRaw: model,
      phone: null,
      phoneStatus: 'invalid_phone',
      skipReason: fromModel.skipReason || 'invalid_phone',
      phoneSource: 'model',
    };
  }

  // 2) Empty model — try VIN only (common: 1234-03XXXXXXXXX)
  const fromVin = tryRaw(vin, 'vin');
  if (fromVin && fromVin.phoneStatus === 'ready') {
    return { phoneRaw: '', ...fromVin };
  }

  return {
    phoneRaw: '',
    phone: null,
    phoneStatus: 'no_phone',
    skipReason: 'no_phone',
    phoneSource: null,
  };
}

function mapRow(r, seconds) {
  const offlineSec =
    r.offline_seconds != null ? Number(r.offline_seconds) : seconds + 1;
  const baseName = r.name || String(r.imei);
  const plate = r.plate_number || '';
  // Avoid "Name (PLATE) (PLATE)" when GPS name already includes the plate
  const displayName =
    plate && !String(baseName).includes(plate) ? `${baseName} (${plate})` : baseName;

  const resolved = resolvePhoneFields(r);
  const { phoneRaw, phone, phoneStatus, skipReason, phoneSource } = resolved;

  let dtServer = r.dt_server;
  if (dtServer && String(dtServer).startsWith('0000-00-00')) dtServer = null;

  return {
    imei: String(r.imei),
    name: r.name || String(r.imei),
    plate: r.plate_number || '',
    phoneRaw: phoneRaw || '',
    phone,
    phoneStatus,
    skipReason,
    phoneSource: phoneSource || null,
    vin: r.vin || '',
    device: r.device || '',
    dtServer,
    offlineHours: Math.round((offlineSec / 3600) * 10) / 10,
    displayName,
  };
}

/**
 * Fetch ALL active offline objects (with or without Transport model).
 * @returns {Promise<{objects: Array, ready: Array, invalid: Array, noPhone: Array, stats: object}>}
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
       ${SQL_NOT_REM_NAME}
       AND (
         o.dt_server IS NULL
         OR CAST(o.dt_server AS CHAR) = '0000-00-00 00:00:00'
         OR o.dt_server < DATE_SUB(UTC_TIMESTAMP(), INTERVAL ? SECOND)
       )
     ORDER BY o.dt_server ASC`,
    [seconds]
  );

  const objects = [];
  const ready = [];
  const invalid = [];
  const noPhone = [];
  let skippedRem = 0;

  for (const r of rows) {
    // Belt-and-suspenders (SQL already filters Rem)
    if (isRemovedTrackerName(r.name)) {
      skippedRem += 1;
      continue;
    }
    const obj = mapRow(r, seconds);
    objects.push(obj);
    if (obj.phoneStatus === 'ready') ready.push(obj);
    else if (obj.phoneStatus === 'invalid_phone') invalid.push(obj);
    else noPhone.push(obj);
  }

  logger.info(
    {
      totalOffline: objects.length,
      ready: ready.length,
      invalid: invalid.length,
      noPhone: noPhone.length,
      skippedRem,
      hours,
    },
    'gps offline objects fetched'
  );

  return {
    objects,
    ready,
    invalid,
    noPhone,
    // Back-compat for callers that used .objects as SMS-ready only
    stats: {
      offlineAll: objects.length,
      offlineSmsReady: ready.length,
      invalidPhones: invalid.length,
      noPhone: noPhone.length,
      skippedRem,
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
       ${SQL_NOT_REM_NAME}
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
 * Group SMS-ready offline objects by normalized customer phone.
 * One customer with N offline objects => one group.
 */
function groupByCustomer(objects) {
  const map = new Map();
  for (const obj of objects) {
    if (!obj.phone) continue;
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
  isRemovedTrackerName,
};
