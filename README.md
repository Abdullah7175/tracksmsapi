# TrackSMS API

Self-hosted WhatsApp messaging service for GPS fleet offline alerts.

Reads **offline trackers** from the live GPS MySQL database (`gs_objects`), groups them by customer phone (stored in `model` / Transport model), and sends **one WhatsApp message per customer** with rate limits, warmup, dedup, and opt-out.

Designed for **office LAN / local server** use. The Node process binds to `127.0.0.1` by default.

## Features

- WhatsApp Web link via QR (`whatsapp-web.js` + LocalAuth)
- Secure HTTP API (`X-API-Key`, helmet, rate limit, zod)
- SQLite-free: **MySQL app DB** for queue, counters, logs, sheet, users
- **Hard daily cap** (default 499) with transactional counters (Asia/Karachi)
- Warmup ramp: 50 → 100 → 200 → 350 → DAILY_LIMIT
- Offline campaign: objects offline **≥ 48h**, one SMS per customer (all their offline objects listed)
- Customer cooldown: **7 days** (min **4 days**) before another message
- Weekly offline sheet auto-sync from live GPS DB
- Opt-out on STOP / unsubscribe / بند
- Local office web portal
- DRY_RUN mode (default on)

## GPS field mapping

| UI label | DB column | Use |
|---------|-----------|-----|
| Transport model | `gs_objects.model` | **Customer mobile** |
| Name | `gs_objects.name` | Object name in message |
| Plate number | `gs_objects.plate_number` | Included in display name |
| Last connection | `gs_objects.dt_server` | Offline detection |
| Active | `gs_objects.active` | Must be `'true'` |

## Project layout

```
src/
  index.js              bootstrap
  config.js
  db/                   MySQL app pool + schema
  whatsapp/client.js
  queue/worker.js + limits.js
  campaign/offline-sheet.js
  adapters/gps-source.js
  routes/… middleware/… utils/…
public/                 office portal UI
scripts/migrate.js, import-csv.js, sync-offline-sheet.js, backup-db.js
tests/
ecosystem.config.js
nginx.conf.example
```

## Quick start (Windows / Ubuntu)

### 1) Install dependencies

```bash
cd tracksmsapi
npm install
```

### 2) Configure `.env`

Copy `.env.example` → `.env` and set:

- `API_KEY` (≥ 32 chars)
- `APP_DB_*` → your app DB (`test` locally)
- `GPS_DB_*` → live GPS DB (`gs`) **read-only preferred**
- Keep `DRY_RUN=true` until ready
- `HOST=127.0.0.1` (do not expose publicly)

### 3) Migrate app tables

```bash
npm run migrate
```

### 4) Run

```bash
npm run dev
# or
npm start
```

Open portal: `http://127.0.0.1:4050/`  
Login: `PORTAL_USER` / `PORTAL_PASSWORD` from `.env`

### 5) Link WhatsApp

- Watch terminal for QR, **or**
- `GET /api/qr` with `X-API-Key` / portal session
- Session persists under `.wwebjs_auth/`

## First-run checklist

1. **Dry run** with 10 numbers (`DRY_RUN=true`) — sync sheet → queue → watch statuses become `sent` (simulated)
2. **Real test** with your own 3 numbers on a test SIM (`DRY_RUN=false`), daily limit still low via warmup
3. **Warmup day 1** — ~50 real customers, then scale

## Business rules

| Rule | Value |
|------|-------|
| Offline threshold | 48 hours (`OFFLINE_HOURS`) |
| Max sends / day | 499 (`DAILY_LIMIT`) |
| Same customer again | after 7 days (`DEDUP_DAYS`), never sooner than 4 (`MIN_RESEND_DAYS`) |
| Multi-object customer | **one** message listing all offline objects |
| Sending window | 09:00–18:00 Asia/Karachi |
| Inter-message delay | 25–75s random |
| Batch pause | 3–8 min every 25–40 messages |

## Campaign flow

```bash
# Preview offline customers from live GPS DB
curl -s -H "X-API-Key: $API_KEY" http://127.0.0.1:4050/api/campaign/preview

# Build / refresh weekly sheet
curl -s -X POST -H "X-API-Key: $API_KEY" -H "Content-Type: application/json" \
  http://127.0.0.1:4050/api/campaign/sync

# Queue eligible customers (respects cooldown + opt-out)
curl -s -X POST -H "X-API-Key: $API_KEY" -H "Content-Type: application/json" \
  http://127.0.0.1:4050/api/campaign/queue
```

Or use the portal buttons: **Sync offline sheet** → **Queue eligible**.

## API examples

```bash
export API_KEY='your-32+-char-key'
export BASE=http://127.0.0.1:4050

# Status
curl -s -H "X-API-Key: $API_KEY" $BASE/api/status | jq

# QR
curl -s -H "X-API-Key: $API_KEY" $BASE/api/qr | jq '.state'

# Single message
curl -s -X POST -H "X-API-Key: $API_KEY" -H "Content-Type: application/json" \
  $BASE/api/messages -d '{"number":"03001234567","text":"Test from TrackSMS","reference":"test1"}'

# Bulk (up to 1000)
curl -s -X POST -H "X-API-Key: $API_KEY" -H "Content-Type: application/json" \
  $BASE/api/messages -d '[{"number":"03001111111","text":"Hi A"},{"number":"03002222222","text":"Hi B"}]'

# Pause / resume
curl -s -X POST -H "X-API-Key: $API_KEY" -H "Content-Type: application/json" \
  $BASE/api/queue/pause -d '{"reason":"manual"}'
curl -s -X POST -H "X-API-Key: $API_KEY" $BASE/api/queue/resume

# Opt-outs
curl -s -H "X-API-Key: $API_KEY" $BASE/api/optouts
curl -s -X POST -H "X-API-Key: $API_KEY" -H "Content-Type: application/json" \
  $BASE/api/optouts -d '{"number":"03001234567","reason":"manual"}'
```

## Ubuntu deploy notes

```bash
# Node 20
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
sudo apt-get install -y nodejs

# Chromium deps for puppeteer / whatsapp-web.js
sudo apt-get install -y chromium-browser fonts-liberation libatk-bridge2.0-0 \
  libgtk-3-0 libxss1 libasound2

# App
cd /opt/tracksmsapi
npm ci --omit=dev
npm run migrate
mkdir -p .wwebjs_auth logs backups
chmod 700 .wwebjs_auth
chmod 600 .env

# pm2
npm i -g pm2
pm2 start ecosystem.config.js
pm2 save
pm2 startup

# ufw (SSH + HTTP/S only)
sudo ufw allow 22
sudo ufw allow 80
sudo ufw allow 443
sudo ufw enable

# Daily DB backup cron
# 15 2 * * * cd /opt/tracksmsapi && node scripts/backup-db.js
```

Use `nginx.conf.example` for reverse proxy + IP allowlist. Prefer a **separate small VPS** for isolation from the GPS backend when possible. pm2 `max_memory_restart` is 700M.

## Security

- Refuse start if `API_KEY` &lt; 32 chars
- Bind `127.0.0.1` only; put nginx/firewall in front for LAN HTTPS
- Timing-safe API key compare
- Phone numbers masked in logs
- Message text redacted from logger
- GPS DB should be a **read-only** MySQL user in production
- Session folder + `.env` permissions: `700` / `600`

## Tests

```bash
npm test
```

## License

Private — ESSPL / fleet ops internal use.
