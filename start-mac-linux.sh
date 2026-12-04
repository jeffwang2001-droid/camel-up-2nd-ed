#!/usr/bin/env bash
set -e
cd "$(dirname "$0")"

if ! command -v node >/dev/null 2>&1; then
  echo "Error: Node.js is not installed. Download it at https://nodejs.org/"
  exit 1
fi

PORT="${PORT:-3000}"
echo "Starting Camel Up (2nd Edition) server on http://localhost:$PORT ..."
node server.js &
SERVER_PID=$!

cleanup() {
  echo ""
  echo "Shutting down Camel Up server..."
  kill "$SERVER_PID" 2>/dev/null || true
}
trap cleanup EXIT INT TERM

sleep 1

if command -v cloudflared >/dev/null 2>&1; then
  echo "Launching Cloudflare Quick Tunnel..."
  echo "Open the https://....trycloudflare.com URL below in Chrome, create a room, and click 'Copy Invite Link'!"
  cloudflared tunnel --url "http://localhost:$PORT"
else
  echo ""
  echo "cloudflared is not installed yet."
  echo "Install it on macOS with:   brew install cloudflared"
  echo "Then in a second terminal run:"
  echo "  cloudflared tunnel --url http://localhost:$PORT"
  echo ""
  wait "$SERVER_PID"
fi
