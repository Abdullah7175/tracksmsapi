#!/usr/bin/env bash
set -euo pipefail

echo "==> TrackSMS Ubuntu helper"
echo "Install Node 20, deps, and prepare directories."

if ! command -v node >/dev/null 2>&1; then
  curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
  sudo apt-get install -y nodejs
fi

sudo apt-get update
sudo apt-get install -y build-essential python3 \
  chromium-browser fonts-liberation libatk-bridge2.0-0 \
  libgtk-3-0 libxss1 libasound2 || true

npm ci
npm run migrate

mkdir -p .wwebjs_auth logs backups
chmod 700 .wwebjs_auth || true
chmod 600 .env 2>/dev/null || true

echo "Done. Next: edit .env, then: npm start  OR  pm2 start ecosystem.config.js"
