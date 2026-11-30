#!/usr/bin/env bash
# TrackSMS install helper for backend 192.168.0.120
# - Uses nvm Node 20 (does NOT replace /usr/bin/node v18)
# - Creates app under /opt/tracksmsapi
# - Expects MariaDB local; creates DB/user if credentials allow
# - Binds portal to 192.168.0.120:4050 (LAN)
#
# Usage (as root or sudo):
#   bash scripts/install-on-backend-120.sh
set -euo pipefail

APP_DIR=/opt/tracksmsapi
REPO_URL=${REPO_URL:-https://github.com/Abdullah7175/tracksmsapi.git}
LAN_IP=${LAN_IP:-192.168.0.120}
APP_PORT=${APP_PORT:-4050}

echo "==> Loading nvm (Node 20)"
export NVM_DIR="${HOME}/.nvm"
if [[ ! -s "$NVM_DIR/nvm.sh" ]]; then
  echo "ERROR: nvm not found at $NVM_DIR. Install nvm + Node 20 first."
  exit 1
fi
# shellcheck disable=SC1090
. "$NVM_DIR/nvm.sh"
nvm use 20 >/dev/null
echo "    node=$(node -v)  npm=$(npm -v)  which=$(which node)"
echo "    system node remains: $(/usr/bin/node -v 2>/dev/null || echo missing)"

echo "==> Chromium / puppeteer OS deps"
apt-get update -y
apt-get install -y \
  fonts-liberation libatk-bridge2.0-0 libgtk-3-0 libxss1 \
  libasound2t64 libnss3 libnspr4 libx11-xcb1 libxcomposite1 \
  libxdamage1 libxrandr2 libgbm1 libpangocairo-1.0-0 \
  ca-certificates curl git || \
apt-get install -y \
  fonts-liberation libatk-bridge2.0-0 libgtk-3-0 libxss1 \
  libasound2 libnss3 libnspr4 libx11-xcb1 libxcomposite1 \
  libxdamage1 libxrandr2 libgbm1 libpangocairo-1.0-0 \
  ca-certificates curl git

echo "==> App directory $APP_DIR"
mkdir -p "$APP_DIR"
if [[ ! -d "$APP_DIR/.git" ]]; then
  git clone "$REPO_URL" "$APP_DIR"
else
  git -C "$APP_DIR" fetch --all
  git -C "$APP_DIR" pull --ff-only origin main || true
fi
cd "$APP_DIR"

if [[ ! -f .env ]]; then
  echo "==> Creating .env (edit passwords after)"
  API_KEY=$(openssl rand -hex 32)
  PORTAL_PASS=$(openssl rand -base64 18 | tr -d '/+=' | cut -c1-16)
  cat > .env <<EOF
HOST=${LAN_IP}
PORT=${APP_PORT}
NODE_ENV=production
TZ=Asia/Karachi

API_KEY=${API_KEY}
PORTAL_USER=admin
PORTAL_PASSWORD=${PORTAL_PASS}

APP_DB_HOST=127.0.0.1
APP_DB_PORT=3306
APP_DB_NAME=tracksms
APP_DB_USER=tracksms_app
APP_DB_PASSWORD=CHANGE_ME_APP_DB_PASSWORD

GPS_DB_HOST=127.0.0.1
GPS_DB_PORT=3306
GPS_DB_NAME=gs
GPS_DB_USER=tracksms_gps
GPS_DB_PASSWORD=CHANGE_ME_GPS_READONLY_PASSWORD

DRY_RUN=true
DAILY_LIMIT=499
OFFLINE_HOURS=48
DEDUP_DAYS=7
MIN_RESEND_DAYS=4
SEND_START_HOUR=9
SEND_END_HOUR=18
DEFAULT_COUNTRY_CODE=92

WA_SESSION_PATH=./.wwebjs_auth
PUPPETEER_NO_SANDBOX=true
EOF
  chmod 600 .env
  echo "    Portal password written to .env (PORTAL_PASSWORD). Change DB passwords before migrate."
else
  echo "    .env already exists — leaving it"
fi

mkdir -p .wwebjs_auth logs backups
chmod 700 .wwebjs_auth

echo "==> npm ci"
npm ci --omit=dev

echo "==> Done package install."
echo "NEXT MANUAL STEPS:"
echo "  1) Create MariaDB DB/user (see scripts/sql-create-tracksms-db.sql)"
echo "  2) Edit $APP_DIR/.env with real DB passwords"
echo "  3) npm run migrate"
echo "  4) Open UFW: ufw allow from 192.168.0.0/24 to any port ${APP_PORT} proto tcp"
echo "  5) Start with pm2 using nvm node (see scripts/pm2-start-nvm20.sh)"
echo "  6) Open http://${LAN_IP}:${APP_PORT}/"
