#!/bin/bash
# Starts the AI Stock Advisor dashboard in the background and opens it in your browser.
# It keeps running after this window closes; stop it with stop-dashboard.command.
# Its output goes to ~/Library/Logs/stocks-advisor/dashboard.log.
cd "$(dirname "$0")" || exit 1
LOG_DIR="$HOME/Library/Logs/stocks-advisor"
LOG="$LOG_DIR/dashboard.log"

address() { sed -n 's/^Dashboard: \([^ ]*\).*/\1/p' "$LOG" 2>/dev/null | tail -n 1; }
fail() { echo "$1"; read -r -p "Press Enter to close. " _; exit 1; }

if pgrep -f 'src/server/index\.ts' >/dev/null; then
  url="$(address)"
  url="${url:-http://127.0.0.1:8787}"
  echo "The dashboard is already running: $url"
  open "$url"
  exit 0
fi
command -v node >/dev/null 2>&1 || fail "Node.js was not found. Install Node.js 24 or newer from https://nodejs.org, then try again."
major="$(node -p 'process.versions.node.split(".")[0]')"
[ "$major" -ge 24 ] || fail "The dashboard needs Node.js 24 or newer; this Mac has $(node -v)."

mkdir -p "$LOG_DIR"
echo "Starting the dashboard..."
nohup node src/server/index.ts >"$LOG" 2>&1 &
pid=$!
disown "$pid" 2>/dev/null
for _ in $(seq 60); do
  sleep 0.5
  url="$(address)"
  if [ -n "$url" ]; then
    echo "The dashboard is running: $url"
    echo "It keeps running in the background. Stop it with stop-dashboard.command."
    open "$url"
    exit 0
  fi
  kill -0 "$pid" 2>/dev/null || break
done
echo "The dashboard did not start. What it reported:"
tail -n 15 "$LOG"
read -r -p "Press Enter to close. " _
exit 1
