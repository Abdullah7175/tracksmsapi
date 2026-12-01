'use strict';

const { normalizePhone } = require('../utils/phone');

/** Digits-only E.164 without + → +92XXXXXXXXXX for Android SMS gateway. */
function toSmsE164(phoneOrRaw, countryCode) {
  let digits = String(phoneOrRaw || '').replace(/\D/g, '');
  if (!digits) {
    const n = normalizePhone(phoneOrRaw, countryCode);
    if (!n.ok) return null;
    digits = n.phone;
  }
  if (!digits) return null;
  return `+${digits}`;
}

module.exports = { toSmsE164 };
