'use strict';

const path = require('path');
const fs = require('fs');
const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const rateLimit = require('express-rate-limit');
const cron = require('node-cron');

const { config } = require('./config');
const logger = require('./utils/logger');
const { closePools, audit } = require('./db');
const { ensureDefaultTemplates } = require('./utils/templates');
const { initWhatsApp, destroyClient, onDisconnected, onReady } = require('./whatsapp/client');
const {
  startWorker,
  stopWorker,
  setPaused,
} = require('./queue/worker');
const { syncOfflineSheet, queueEligibleFromSheet } = require('./campaign/offline-sheet');
const { notFound, errorHandler } = require('./middleware/error');
const portalRouter = require('./routes/portal');
const { portalAuth } = require('./routes/portal');

process.env.TZ = config.tz;

const app = express();

app.disable('x-powered-by');
app.set('trust proxy', false);

app.use(
  helmet({
    contentSecurityPolicy: false,
    crossOriginEmbedderPolicy: false,
  })
);

// Local office only — allow LAN origins, never reflect arbitrary Origin
app.use(
  cors({
    origin: (origin, cb) => {
      if (!origin) return cb(null, true);
      try {
        const u = new URL(origin);
        const host = u.hostname;
        const local =
          host === 'localhost' ||
          host === '127.0.0.1' ||
          host.startsWith('192.168.') ||
          host.startsWith('10.') ||
          /^172\.(1[6-9]|2\d|3[0-1])\./.test(host);
        return cb(null, local);
      } catch {
        return cb(null, false);
      }
    },
  })
);

app.use(express.json({ limit: '1mb' }));
app.use(
  rateLimit({
    windowMs: 60 * 1000,
    max: 60,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'rate_limited' },
  })
);

// Static portal (local UI)
const publicDir = path.join(__dirname, '..', 'public');
app.use(express.static(publicDir));

app.get('/api/health', (req, res) => {
  res.json({ ok: true, service: 'tracksmsapi' });
});

app.use('/api/portal', portalRouter);

// Protected API — API key OR portal session
app.use('/api', portalAuth);
app.use('/api/status', require('./routes/status'));
app.use('/api/qr', require('./routes/qr'));
app.use('/api/messages', require('./routes/messages'));
app.use('/api/queue', require('./routes/queue'));
app.use('/api/optouts', require('./routes/optouts'));
app.use('/api/campaign', require('./routes/campaign'));

app.use(notFound);
app.use(errorHandler);

let server = null;
let shuttingDown = false;

async function bootstrap() {
  // Ensure dirs
  fs.mkdirSync(path.resolve(config.waSessionPath), { recursive: true });
  fs.mkdirSync(path.join(__dirname, '..', 'logs'), { recursive: true });
  fs.mkdirSync(path.join(__dirname, '..', 'backups'), { recursive: true });

  await ensureDefaultTemplates();

  // WhatsApp
  await initWhatsApp();

  onDisconnected(async (reason) => {
    await setPaused(true, `disconnected:${reason}`);
  });
  onReady(() => {
    logger.info('WA ready — worker may send when unpaused and in window');
  });

  startWorker();

  // Periodic offline sheet sync
  if (cron.validate(config.sheetSyncCron)) {
    cron.schedule(
      config.sheetSyncCron,
      async () => {
        try {
          const sync = await syncOfflineSheet();
          logger.info(sync, 'scheduled sheet sync');
          if (config.sheetAutoQueue) {
            const q = await queueEligibleFromSheet({ limit: config.dailyLimit });
            logger.info(q, 'scheduled sheet queue');
          }
        } catch (err) {
          logger.error({ err: err.message }, 'scheduled sheet sync failed');
        }
      },
      { timezone: config.tz }
    );
  }

  server = app.listen(config.port, config.host, () => {
    logger.info(
      {
        host: config.host,
        port: config.port,
        dryRun: config.dryRun,
        dailyLimit: config.dailyLimit,
      },
      'tracksmsapi listening (bind local only)'
    );
    audit('startup', `Listening on ${config.host}:${config.port}`);
  });
}

async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'graceful shutdown');
  try {
    await stopWorker();
  } catch (_) {}
  try {
    await destroyClient();
  } catch (_) {}
  try {
    await closePools();
  } catch (_) {}
  if (server) {
    await new Promise((resolve) => server.close(resolve));
  }
  process.exit(0);
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

bootstrap().catch((err) => {
  console.error('[fatal]', err);
  process.exit(1);
});
