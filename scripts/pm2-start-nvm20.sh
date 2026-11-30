#!/usr/bin/env bash
# Start TrackSMS under pm2 with nvm Node 20 interpreter
set -euo pipefail

APP_DIR=/opt/tracksmsapi
export NVM_DIR="${HOME}/.nvm"
. "$NVM_DIR/nvm.sh"
nvm use 20 >/dev/null

NODE_BIN="$(nvm which 20)"
echo "Using $NODE_BIN"

cd "$APP_DIR"

if ! command -v pm2 >/dev/null 2>&1; then
  npm install -g pm2
fi

# ecosystem uses "node" from PATH; force interpreter
pm2 delete tracksmsapi 2>/dev/null || true
pm2 start src/index.js \
  --name tracksmsapi \
  --interpreter "$NODE_BIN" \
  --max-memory-restart 700M \
  --time
pm2 save
pm2 status tracksmsapi
echo "Portal: http://192.168.0.120:4050/"
