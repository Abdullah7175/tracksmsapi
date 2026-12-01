# SMS Channel (Android Gateway)

Additive feature. **Default `send_channel_mode=whatsapp`** — existing WhatsApp behavior is unchanged until you switch mode in Settings.

## Modes

| Mode | Behavior |
|------|----------|
| `whatsapp` | Current queue worker path only (default) |
| `sms` | Android SMS gateway pool only |
| `hybrid` | WhatsApp first; SMS if not on WA / WA failed / WA unavailable |

## Android phone setup

1. Install [SMS Gateway for Android](https://github.com/capcom6/android-sms-gateway) (local server mode).
2. Enable **Local Server**, set username/password, port `8080`.
3. Give the phone a **static LAN IP** (e.g. `192.168.0.150`).
4. Disable battery optimization; keep on charger; screen can sleep.
5. Use a SIM with an SMS bundle.
6. Portal → **SMS Gateway** → Add device → Base URL `http://192.168.0.150:8080` → Test connection → Test SMS to your number.

Payload formats:
- `textMessage` (newer): `{ "textMessage": { "text": "..." }, "phoneNumbers": ["+92..."] }`
- `legacy`: `{ "message": "...", "phoneNumbers": ["+92..."] }`

## Migrate

```bash
cd /opt/tracksmsapi
git pull
npm run migrate:sms
pm2 restart tracksmsapi
```

## Rollback

Set **Sending channel mode** = `whatsapp` (or `send_channel_mode=whatsapp` in settings).  
No other code path changes. SMS tables/columns can remain unused.

## First-run checklist

1. Mode `whatsapp` — confirm sends still use WhatsApp only.
2. Add gateway → Test connection.
3. Send one test SMS to your number (Dry Run OFF for that test, or use test endpoint).
4. Dry-run ON → mode `sms` → queue 10 → Start → statuses `sent` with `dry_run_simulated`, no `customer_sends`.
5. Mode `sms` → 10 real customers (low limit).
6. Mode `hybrid` with WA restricted → SMS continues.

## API examples

```bash
# List gateways
curl -s -H "X-API-Key: $API_KEY" http://127.0.0.1:4050/api/sms/gateways

# Add gateway
curl -s -X POST -H "X-API-Key: $API_KEY" -H "Content-Type: application/json" \
  http://127.0.0.1:4050/api/sms/gateways \
  -d '{"name":"Android1","base_url":"http://192.168.0.150:8080","username":"user","password":"pass"}'

# Test connection
curl -s -X POST -H "X-API-Key: $API_KEY" \
  http://127.0.0.1:4050/api/sms/gateways/1/test

# Test SMS
curl -s -X POST -H "X-API-Key: $API_KEY" -H "Content-Type: application/json" \
  http://127.0.0.1:4050/api/sms/gateways/1/test-sms \
  -d '{"phone":"03001234567","text":"TrackSMS test"}'

# SMS status
curl -s -H "X-API-Key: $API_KEY" http://127.0.0.1:4050/api/sms/status
```
