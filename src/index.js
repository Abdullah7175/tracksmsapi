'use strict';

const path = require('path');
const fs = require('fs');
const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const rateLimit = require('express-rate-limit');
const cron = require('node-cron');

const { config } = require('./config');
const settings = require('./settings');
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
    max: 120,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'rate_limited' },
  })
);

const publicDir = path.join(__dirname, '..', 'public');
app.use(express.static(publicDir));

app.get('/api/health', (req, res) => {
  res.json({ ok: true, service: 'tracksmsapi' });
});

app.use('/api/portal', portalRouter);

app.use('/api', portalAuth);
app.use('/api/status', require('./routes/status'));
app.use('/api/qr', require('./routes/qr'));
app.use('/api/whatsapp', require('./routes/whatsapp'));
app.use('/api/settings', require('./routes/settings'));
app.use('/api/messages', require('./routes/messages'));
app.use('/api/queue', require('./routes/queue'));
app.use('/api/optouts', require('./routes/optouts'));
app.use('/api/campaign', require('./routes/campaign'));
app.use('/api/templates', require('./routes/templates'));
app.use('/api/sms', require('./routes/sms'));

app.use(notFound);
app.use(errorHandler);

let server = null;
let shuttingDown = false;
let sheetCronJob = null;

async function bootstrap() {
  fs.mkdirSync(path.resolve(config.waSessionPath), { recursive: true });
  fs.mkdirSync(path.join(__dirname, '..', 'logs'), { recursive: true });
  fs.mkdirSync(path.join(__dirname, '..', 'backups'), { recursive: true });

  await settings.load();
  // Remove auto opt-out footer (was appending "Reply STOP to opt out.")
  try {
    const foot = String(settings.get('opt_out_footer') || '').trim();
    if (!foot || /reply\s+stop\s+to\s+opt\s+out/i.test(foot)) {
      await settings.setMany({ opt_out_footer: '' });
    }
  } catch (_) {}
  try {
    const { ensureDailyCountersSchema } = require('./queue/limits');
    await ensureDailyCountersSchema();
  } catch (_) {}
  try {
    const { ensureGatewaysTable } = require('./sms/gateway-pool');
    await ensureGatewaysTable();
    const { ensureMessageChannelColumns } = require('./senders/channel-router');
    await ensureMessageChannelColumns();
    const { ensureSmsTemplateColumn } = require('./sms/templates');
    await ensureSmsTemplateColumn();
  } catch (err) {
    logger.warn({ err: err.message }, 'SMS channel schema ensure skipped');
  }
  await ensureDefaultTemplates();

  // Restore saved WhatsApp sessions (QR only in portal — not terminal)
  await initWhatsApp();

  onDisconnected(async (reason) => {
    const { listSessions } = require('./whatsapp/client');
    if (!listSessions().some((s) => s.ready)) {
      await setPaused(true, `disconnected:${reason}`);
    }
  });
  onReady(() => {
    logger.info('WA account ready — worker may send when unpaused and in window');
  });

  const rtBoot = settings.runtime();
  // Manual control: do not send until operator clicks Start sending
  if (rtBoot.workerStartPaused) {
    await setPaused(true, 'awaiting_manual_start');
  }

  startWorker();

  if (rtBoot.sheetSyncOnStartup) {
    syncOfflineSheet()
      .then((sync) => logger.info(sync, 'startup sheet sync'))
      .catch((err) => logger.error({ err: err.message }, 'startup sheet sync failed'));
  }

  const cronExpr = settings.runtime().sheetSyncCron;
  if (cron.validate(cronExpr)) {
    sheetCronJob = cron.schedule(
      cronExpr,
      async () => {
        try {
          const rt = settings.runtime();
          const sync = await syncOfflineSheet();
          logger.info(sync, 'scheduled sheet sync');
          if (rt.sheetAutoQueue) {
            const q = await queueEligibleFromSheet({ limit: rt.dailyLimit });
            logger.info(q, 'scheduled sheet queue');
          }
        } catch (err) {
          logger.error({ err: err.message }, 'scheduled sheet sync failed');
        }
      },
      { timezone: config.tz }
    );
  }

  const rt = settings.runtime();
  server = app.listen(config.port, config.host, () => {
    logger.info(
      {
        host: config.host,
        port: config.port,
        dryRun: rt.dryRun,
        dailyLimit: rt.dailyLimit,
      },
      'tracksmsapi listening — open portal for WhatsApp QR'
    );
    audit('startup', `Listening on ${config.host}:${config.port}`);
  });
}

async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, 'graceful shutdown');
  try {
    if (sheetCronJob) sheetCronJob.stop();
  } catch (_) {}
  try {
    await stopWorker();
  } catch (_) {}
  try {
    // destroy() keeps LocalAuth on disk — next start restores without QR
    await destroyClient();
  } catch (_) {}
  // Brief pause so Chromium finishes writing session files
  await new Promise((r) => setTimeout(r, 1500));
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
