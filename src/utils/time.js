'use strict';

const { config } = require('../config');
const settings = require('../settings');

/** Calendar day key YYYY-MM-DD in Asia/Karachi (or configured TZ). */
function dayKey(date = new Date(), timeZone = config.tz) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const y = parts.find((p) => p.type === 'year')?.value;
  const m = parts.find((p) => p.type === 'month')?.value;
  const d = parts.find((p) => p.type === 'day')?.value;
  if (y && m && d) return `${y}-${m}-${d}`;
  const raw = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
  const m2 = String(raw).match(/(\d{4})\D+(\d{2})\D+(\d{2})/);
  return m2 ? `${m2[1]}-${m2[2]}-${m2[3]}` : raw.slice(0, 10);
}

/** Hour 0-23 in configured TZ. */
function hourInTz(date = new Date(), timeZone = config.tz) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour: 'numeric',
    hour12: false,
  }).formatToParts(date);
  const h = parts.find((p) => p.type === 'hour');
  let hour = parseInt(h?.value || '0', 10);
  if (hour === 24) hour = 0;
  return hour;
}

function isWithinSendingWindow(date = new Date()) {
  const h = hourInTz(date);
  const start = Number(settings.get('send_start_hour') ?? config.sendStartHour);
  const end = Number(settings.get('send_end_hour') ?? config.sendEndHour);
  return h >= start && h < end;
}

/** Monday of current week (Asia/Karachi) as YYYY-MM-DD. */
function weekKey(date = new Date(), timeZone = config.tz) {
  const key = dayKey(date, timeZone);
  // Build a date at noon UTC-ish from key parts, then find Monday in TZ via weekday
  const weekday = new Intl.DateTimeFormat('en-US', {
    timeZone,
    weekday: 'short',
  }).format(date);
  const map = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  const dow = map[weekday] ?? 1;
  const offset = dow === 0 ? 6 : dow - 1; // days since Monday
  const d = new Date(date.getTime() - offset * 24 * 60 * 60 * 1000);
  return dayKey(d, timeZone);
}

function daysBetweenKeys(a, b) {
  const [ay, am, ad] = a.split('-').map(Number);
  const [by, bm, bd] = b.split('-').map(Number);
  const da = Date.UTC(ay, am - 1, ad);
  const db = Date.UTC(by, bm - 1, bd);
  return Math.round((db - da) / 86400000);
}

function formatDisplayDt(date, timeZone = config.tz) {
  if (!date) return 'unknown time';
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) return 'unknown time';
  return new Intl.DateTimeFormat('en-GB', {
    timeZone,
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).format(d);
}

function randomInt(min, max) {
  const a = Math.ceil(min);
  const b = Math.floor(max);
  return Math.floor(Math.random() * (b - a + 1)) + a;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

module.exports = {
  dayKey,
  hourInTz,
  isWithinSendingWindow,
  weekKey,
  daysBetweenKeys,
  formatDisplayDt,
  randomInt,
  sleep,
};
