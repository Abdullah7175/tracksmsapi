'use strict';

const { config } = require('../config');

/**
 * Normalize Pakistani (and generic) mobiles to digits-only E.164 without +.
 * 03001234567 -> 923001234567
 * +92 300 1234567 -> 923001234567
 */
function normalizePhone(raw, countryCode) {
  if (raw == null) {
    return { ok: false, error: 'empty', phone: null };
  }

  let s = String(raw).trim();
  if (!s) return { ok: false, error: 'empty', phone: null };

  s = s.replace(/[\s\-\(\)\.]/g, '');
  if (s.startsWith('+')) s = s.slice(1);
  if (s.startsWith('00')) s = s.slice(2);

  // Keep digits only
  if (!/^\d+$/.test(s)) {
    return { ok: false, error: 'non_numeric', phone: null };
  }

  let cc = countryCode;
  if (cc == null) {
    try {
      cc = require('../settings').get('default_country_code');
    } catch (_) {
      cc = config.defaultCountryCode;
    }
  }
  cc = String(cc || config.defaultCountryCode || '92');

  // Local PK mobile: 03XXXXXXXXX (11 digits)
  if (s.length === 11 && s.startsWith('0')) {
    s = cc + s.slice(1);
  } else if (s.length === 10 && s.startsWith('3')) {
    // 3XXXXXXXXX without leading 0
    s = cc + s;
  } else if (s.startsWith(cc)) {
    // already country-coded
  } else if (s.length >= 10 && s.length <= 15) {
    // leave as-is if plausible international
  } else {
    return { ok: false, error: 'invalid_length', phone: null };
  }

  // Pakistan mobiles: 92 + 10 digits starting with 3 => 12 digits total
  if (cc === '92') {
    if (!(s.length === 12 && s.startsWith('92') && s[2] === '3')) {
      return { ok: false, error: 'invalid_pk_mobile', phone: null, raw: s };
    }
  } else if (s.length < 10 || s.length > 15) {
    return { ok: false, error: 'invalid_length', phone: null };
  }

  return { ok: true, phone: s, error: null };
}

function toWhatsAppId(phone) {
  return `${phone}@c.us`;
}

module.exports = { normalizePhone, toWhatsAppId };
