'use strict';

require('dotenv').config();

async function main() {
  // Load after dotenv
  const { syncOfflineSheet, queueEligibleFromSheet } = require('../src/campaign/offline-sheet');
  const autoQueue = process.argv.includes('--queue');

  const sync = await syncOfflineSheet();
  console.log('sync:', sync);

  if (autoQueue) {
    const q = await queueEligibleFromSheet();
    console.log('queue:', q);
  }

  const { closePools } = require('../src/db');
  await closePools();
  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
