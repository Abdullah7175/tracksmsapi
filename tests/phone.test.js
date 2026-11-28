'use strict';

process.env.API_KEY = process.env.API_KEY || 'a'.repeat(32);
process.env.DEFAULT_COUNTRY_CODE = '92';

const { normalizePhone } = require('../src/utils/phone');

describe('normalizePhone', () => {
  it('converts 03xxxxxxxxx to 92', () => {
    expect(normalizePhone('03001234567')).toEqual({
      ok: true,
      phone: '923001234567',
      error: null,
    });
  });

  it('handles spaces and plus', () => {
    expect(normalizePhone('+92 300 1234567').phone).toBe('923001234567');
  });

  it('handles 10-digit local without 0', () => {
    expect(normalizePhone('3001234567').phone).toBe('923001234567');
  });

  it('rejects short numbers', () => {
    expect(normalizePhone('123').ok).toBe(false);
  });

  it('rejects non numeric', () => {
    expect(normalizePhone('abc').ok).toBe(false);
  });
});
