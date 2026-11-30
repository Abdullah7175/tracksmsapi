#!/usr/bin/env bash
# TrackSMS install helper for backend 192.168.0.120
# - Uses nvm Node 20 (does NOT replace /usr/bin/node v18)
# - Creates /opt/tracksmsapi, MariaDB DB/users, UFW LAN :4050, pm2
#
# Prereq: nvm + Node 20 already installed for this user
# Usage:  sudo -E bash /opt/tracksmsapi/scripts/install-on-backend-120.sh
#    or:  bash scripts/install-on-backend-120.sh   (as root with nvm loaded)
set -euo pipefail

APP_DIR=/opt/tracksmsapi
REPO_URL=${REPO_URL:-https://github.com/Abdullah7175/tracksmsapi.git}
LAN_IP=${LAN_IP:-192.168.0.120}
APP_PORT=${APP_PORT:-4050}
LAN_CIDR=${LAN_CIDR:-192.168.0.0/24}

echo "==> Loading nvm (Node 20)"
export NVM_DIR="${HOME}/.nvm"
if [[ ! -s "$NVM_DIR/nvm.sh" ]]; then
  echo "ERROR: nvm not found. Run nvm install 20 first."
  exit 1
fi
# shellcheck disable=SC1090
. "$NVM_DIR/nvm.sh"
nvm use 20 >/dev/null
NODE_BIN="$(nvm which 20)"
echo "    node=$(node -v) which=$(which node)"
echo "    system node=$(/usr/bin/node -v)"

echo "==> OS deps for Chromium / git"
export DEBIAN_FRONTEND=noninteractive
apt-get update -y
apt-get install -y \
  fonts-liberation libatk-bridge2.0-0 libgtk-3-0 libxss1 \
  libnss3 libnspr4 libx11-xcb1 libxcomposite1 \
  libxdamage1 libxrandr2 libgbm1 libpangocairo-1.0-0 \
  ca-certificates curl git openssl \
  libasound2t64 2>/dev/null || \
apt-get install -y \
  fonts-liberation libatk-bridge2.0-0 libgtk-3-0 libxss1 \
  libnss3 libnspr4 libx11-xcb1 libxcomposite1 \
  libxdamage1 libxrandr2 libgbm1 libpangocairo-1.0-0 \
  ca-certificates curl git openssl libasound2

echo "==> Clone / update $APP_DIR"
mkdir -p "$APP_DIR"
if [[ ! -d "$APP_DIR/.git" ]]; then
  git clone "$REPO_URL" "$APP_DIR"
else
  git -C "$APP_DIR" pull --ff-only origin main || true
fi
cd "$APP_DIR"

API_KEY=$(openssl rand -hex 32)
PORTAL_PASS=$(openssl rand -base64 18 | tr -d '/+=' | cut -c1-16)
APP_DB_PASS=$(openssl rand -base64 24 | tr -d '/+=' | cut -c1-24)
GPS_DB_PASS=$(openssl rand -base64 24 | tr -d '/+=' | cut -c1-24)

if [[ ! -f .env ]]; then
  echo "==> Writing .env"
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
APP_DB_PASSWORD=${APP_DB_PASS}

GPS_DB_HOST=127.0.0.1
GPS_DB_PORT=3306
GPS_DB_NAME=gs
GPS_DB_USER=tracksms_gps
GPS_DB_PASSWORD=${GPS_DB_PASS}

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
else
  echo "==> .env exists — reusing (not overwriting passwords)"
  # shellcheck disable=SC1091
  set -a; . ./.env; set +a
  APP_DB_PASS=${APP_DB_PASSWORD}
  GPS_DB_PASS=${GPS_DB_PASSWORD}
  PORTAL_PASS=${PORTAL_PASSWORD}
fi

mkdir -p .wwebjs_auth logs backups
chmod 700 .wwebjs_auth

echo "==> MariaDB database + users (localhost only)"
mysql <<SQL
CREATE DATABASE IF NOT EXISTS tracksms CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE USER IF NOT EXISTS 'tracksms_app'@'127.0.0.1' IDENTIFIED BY '${APP_DB_PASS}';
CREATE USER IF NOT EXISTS 'tracksms_app'@'localhost' IDENTIFIED BY '${APP_DB_PASS}';
ALTER USER 'tracksms_app'@'127.0.0.1' IDENTIFIED BY '${APP_DB_PASS}';
ALTER USER 'tracksms_app'@'localhost' IDENTIFIED BY '${APP_DB_PASS}';
GRANT ALL PRIVILEGES ON tracksms.* TO 'tracksms_app'@'127.0.0.1';
GRANT ALL PRIVILEGES ON tracksms.* TO 'tracksms_app'@'localhost';

CREATE USER IF NOT EXISTS 'tracksms_gps'@'127.0.0.1' IDENTIFIED BY '${GPS_DB_PASS}';
CREATE USER IF NOT EXISTS 'tracksms_gps'@'localhost' IDENTIFIED BY '${GPS_DB_PASS}';
ALTER USER 'tracksms_gps'@'127.0.0.1' IDENTIFIED BY '${GPS_DB_PASS}';
ALTER USER 'tracksms_gps'@'localhost' IDENTIFIED BY '${GPS_DB_PASS}';
GRANT SELECT ON gs.* TO 'tracksms_gps'@'127.0.0.1';
GRANT SELECT ON gs.* TO 'tracksms_gps'@'localhost';

FLUSH PRIVILEGES;
SQL

echo "==> npm ci + migrate"
npm ci --omit=dev
npm run migrate

echo "==> UFW LAN-only portal port ${APP_PORT}"
if command -v ufw >/dev/null 2>&1; then
  ufw allow from "${LAN_CIDR}" to any port "${APP_PORT}" proto tcp comment 'TrackSMS portal LAN' || true
  ufw status | grep -E "${APP_PORT}|Status" || true
fi

echo "==> pm2 start with nvm Node 20"
if ! command -v pm2 >/dev/null 2>&1; then
  npm install -g pm2
fi
pm2 delete tracksmsapi 2>/dev/null || true
pm2 start src/index.js \
  --name tracksmsapi \
  --interpreter "${NODE_BIN}" \
  --max-memory-restart 700M \
  --time
pm2 save

echo
echo "============================================"
echo " TrackSMS installed"
echo " Portal:  http://${LAN_IP}:${APP_PORT}/"
echo " User:    admin"
echo " Pass:    (see /opt/tracksmsapi/.env PORTAL_PASSWORD)"
grep -E '^PORTAL_PASSWORD=' .env || true
echo " DRY_RUN is true — connect WhatsApp from portal before live sends"
echo " System Node 18 untouched: $(/usr/bin/node -v)"
echo "============================================"
pm2 status tracksmsapi
