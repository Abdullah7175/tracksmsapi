'use strict';

/** Mask phone for logs: 923001234567 -> 92300****567 */
function maskPhone(phone) {
  const s = String(phone || '').replace(/\D/g, '');
  if (s.length < 8) return '***';
  return `${s.slice(0, 5)}****${s.slice(-3)}`;
}

function maskText(text, max = 40) {
  const t = String(text || '');
  if (!t) return '';
  return t.length <= max ? '[text redacted]' : `[text ${t.length} chars redacted]`;
}

module.exports = { maskPhone, maskText };
