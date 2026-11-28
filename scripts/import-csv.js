'use strict';

/**
 * Usage:
 *   node scripts/import-csv.js ./customers.csv
 *   node scripts/import-csv.js ./customers.csv --dry-run
 *
 * CSV columns: number, name, object, since
 * (header row required)
 */

require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { normalizePhone } = require('../src/utils/phone');
const { config } = require('../src/config');

function parseCsv(text) {
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  if (!lines.length) return [];
  const headers = lines[0].split(',').map((h) => h.trim().toLowerCase());
  const rows = [];
  for (let i = 1; i < lines.length; i++) {
    const cols = lines[i].split(',').map((c) => c.trim());
    const obj = {};
    headers.forEach((h, idx) => {
      obj[h] = cols[idx] || '';
    });
    rows.push(obj);
  }
  return rows;
}

async function main() {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const file = args.find((a) => !a.startsWith('--'));
  if (!file) {
    console.error('Usage: node scripts/import-csv.js <file.csv> [--dry-run]');
    process.exit(1);
  }
  const abs = path.resolve(file);
  const text = fs.readFileSync(abs, 'utf8');
  const rows = parseCsv(text);

  let valid = 0;
  let invalid = 0;
  const payload = [];

  for (const r of rows) {
    const norm = normalizePhone(r.number || r.phone || r.mobile);
    if (!norm.ok) {
      invalid += 1;
      console.log('INVALID', r.number, norm.error);
      continue;
    }
    valid += 1;
    const objects = r.object || r.objects || r.name || 'your vehicle';
    const since = r.since || 'recently';
    const textMsg = `Dear Customer, your vehicle tracker ${objects} has been offline since ${since}. Please contact our technical team for a checkup.`;
    payload.push({
      number: norm.phone,
      text: textMsg,
      reference: r.reference || `csv:${norm.phone}`,
      object_names: objects,
    });
  }

  console.log({ total: rows.length, valid, invalid, dryRun });

  if (dryRun) {
    console.log('Dry-run only — nothing queued.');
    console.log('Sample:', payload.slice(0, 3));
    return;
  }

  // Post in chunks of 500
  const base = `http://${config.host}:${config.port}`;
  for (let i = 0; i < payload.length; i += 500) {
    const chunk = payload.slice(i, i + 500);
    const res = await fetch(`${base}/api/messages`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-API-Key': config.apiKey,
      },
      body: JSON.stringify(chunk),
    });
    const json = await res.json();
    console.log(`chunk ${i}-${i + chunk.length}:`, json.accepted, 'accepted', json.rejected, 'rejected');
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
