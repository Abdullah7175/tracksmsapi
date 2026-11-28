'use strict';

process.env.API_KEY = process.env.API_KEY || 'a'.repeat(32);
process.env.TZ = 'Asia/Karachi';
process.env.SEND_START_HOUR = '9';
process.env.SEND_END_HOUR = '18';

const { isWithinSendingWindow, dayKey, weekKey, daysBetweenKeys } = require('../src/utils/time');

describe('sending window & dates', () => {
  it('dayKey format', () => {
    expect(dayKey(new Date('2026-03-15T10:00:00Z'))).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('daysBetweenKeys', () => {
    expect(daysBetweenKeys('2026-03-01', '2026-03-08')).toBe(7);
  });

  it('weekKey is a date string', () => {
    expect(weekKey(new Date('2026-03-18T12:00:00+05:00'))).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('isWithinSendingWindow returns boolean', () => {
    expect(typeof isWithinSendingWindow(new Date())).toBe('boolean');
  });
});
