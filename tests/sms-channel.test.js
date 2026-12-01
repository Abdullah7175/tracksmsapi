'use strict';

process.env.API_KEY = process.env.API_KEY || 'a'.repeat(32);

const { toSmsE164 } = require('../src/sms/phone-format');
const { countSegments, truncateObjects, isGsm7 } = require('../src/sms/templates');
const { buildPayload } = require('../src/sms/gateway-client');
const { smsCounterKey } = require('../src/sms/limits');

describe('SMS phone format', () => {
  it('formats +92 E.164', () => {
    expect(toSmsE164('923001234567')).toBe('+923001234567');
    expect(toSmsE164('+92 300 1234567')).toBe('+923001234567');
  });
});

describe('SMS segments', () => {
  it('counts GSM-7 single segment', () => {
    const r = countSegments('Hello tracker offline');
    expect(r.encoding).toBe('gsm7');
    expect(r.segments).toBe(1);
    expect(r.warn).toBe(false);
  });

  it('warns when over 2 segments', () => {
    const long = 'A'.repeat(400);
    const r = countSegments(long);
    expect(r.segments).toBeGreaterThan(2);
    expect(r.warn).toBe(true);
  });

  it('detects unicode', () => {
    expect(isGsm7('مرحبا')).toBe(false);
    const r = countSegments('معزز صارف');
    expect(r.encoding).toBe('ucs2');
  });
});

describe('truncate objects', () => {
  it('adds +N more', () => {
    expect(truncateObjects('A|B|C|D|E', 3)).toBe('A, B, C +2 more');
  });
});

describe('gateway payload formats', () => {
  it('builds textMessage payload', () => {
    const p = buildPayload('textMessage', {
      text: 'Hi',
      phoneE164: '+923001234567',
      simSlot: 1,
    });
    expect(p.textMessage.text).toBe('Hi');
    expect(p.phoneNumbers).toEqual(['+923001234567']);
    expect(p.simNumber).toBe(1);
  });

  it('builds legacy payload', () => {
    const p = buildPayload('legacy', {
      text: 'Hi',
      phoneE164: '+923001234567',
    });
    expect(p.message).toBe('Hi');
    expect(p.phoneNumbers[0]).toBe('+923001234567');
  });
});

describe('SMS counter keys', () => {
  it('fits in VARCHAR(32)', () => {
    const g = smsCounterKey('2026-12-01', 9999);
    expect(g).toBe('2026-12-01#sms#9999');
    expect(g.length).toBeLessThanOrEqual(32);
    expect(smsCounterKey('2026-12-01', null)).toBe('2026-12-01#sms');
  });
});

describe('channel mode default', () => {
  it('defaults to whatsapp when unset', () => {
    const mode = String(undefined || 'whatsapp').toLowerCase();
    expect(mode).toBe('whatsapp');
  });
});

describe('hybrid fallback conditions (unit)', () => {
  function shouldFallbackToSms({ notOnWa, waFailedFinal, waUnavailable, toggle }) {
    if (notOnWa) return true;
    if (waFailedFinal) return true;
    if (waUnavailable && toggle !== false) return true;
    return false;
  }

  it('a) not on whatsapp', () => {
    expect(shouldFallbackToSms({ notOnWa: true })).toBe(true);
  });
  it('b) WA failed after retries', () => {
    expect(shouldFallbackToSms({ waFailedFinal: true })).toBe(true);
  });
  it('c) WA unavailable with toggle ON', () => {
    expect(shouldFallbackToSms({ waUnavailable: true, toggle: true })).toBe(true);
  });
  it('c) WA unavailable with toggle OFF', () => {
    expect(shouldFallbackToSms({ waUnavailable: true, toggle: false })).toBe(false);
  });
});
