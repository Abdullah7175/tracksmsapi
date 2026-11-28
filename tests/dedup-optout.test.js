'use strict';

process.env.API_KEY = process.env.API_KEY || 'a'.repeat(32);
process.env.DEDUP_DAYS = '7';
process.env.MIN_RESEND_DAYS = '4';

const { config } = require('../src/config');

describe('dedup / cooldown config', () => {
  it('dedup is at least min resend', () => {
    expect(config.dedupDays).toBeGreaterThanOrEqual(config.minResendDays);
  });

  it('defaults protect customers', () => {
    expect(config.dedupDays).toBe(7);
    expect(config.minResendDays).toBe(4);
  });
});
