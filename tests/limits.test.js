'use strict';

process.env.API_KEY = process.env.API_KEY || 'a'.repeat(32);
process.env.WARMUP_ENABLED = 'true';
process.env.DAILY_LIMIT = '499';

const { limitForWarmupDay } = require('../src/queue/limits');
const { config } = require('../src/config');

describe('warmup limits', () => {
  it('ramps correctly', () => {
    expect(limitForWarmupDay(1)).toBe(config.warmup[1]);
    expect(limitForWarmupDay(2)).toBe(config.warmup[2]);
    expect(limitForWarmupDay(3)).toBe(config.warmup[3]);
    expect(limitForWarmupDay(4)).toBe(config.warmup[4]);
    expect(limitForWarmupDay(5)).toBe(config.dailyLimit);
    expect(limitForWarmupDay(30)).toBe(config.dailyLimit);
  });

  it('never exceeds hard cap', () => {
    expect(limitForWarmupDay(5)).toBeLessThanOrEqual(499);
  });
});
