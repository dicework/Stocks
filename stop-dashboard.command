#!/bin/bash
# Stops the AI Stock Advisor dashboard. It asks the dashboard to stop by itself first,
# so it closes cleanly and frees the lock for your other computers; a scan or Claude
# review in progress is not cut off without asking.
cd "$(dirname "$0")" || exit 1
LOG="$HOME/Library/Logs/stocks-advisor/dashboard.log"
running() { pgrep -f 'src/server/index\.ts' >/dev/null; }

if ! running; then echo "The dashboard is not running."; sleep 2; exit 0; fi
url="$(sed -n 's/^Dashboard: \([^ ]*\).*/\1/p' "$LOG" 2>/dev/null | tail -n 1)"
url="${url:-http://127.0.0.1:8787}"

job="$(curl -s --max-time 5 "$url/api/state" | node -e '
let s = "";
process.stdin.on("data", (d) => (s += d)).on("end", () => {
  const names = { scan: "scan", journal: "price update", deep: "news check", "deep-batch": "batch of news checks", trends: "Trends scan", "trend-review": "news check", "trend-summary": "weekly summary", gold: "Gold mines scan", crypto: "crypto scan", "crypto-backtest": "crypto test on past prices" };
  try { const job = JSON.parse(s).job; if (job && job.running) console.log(names[job.kind] ?? job.kind); } catch {}
});')"
if [ -n "$job" ]; then
  read -r -p "A $job is still running and would be cut off. Stop anyway? (y/n) " answer
  case "$answer" in [yY]*) ;; *) echo "Left running."; sleep 2; exit 0 ;; esac
fi

curl -s --max-time 5 -X POST -H "x-advisor-action: 1" "$url/api/shutdown" >/dev/null
for _ in $(seq 20); do running || break; sleep 0.25; done
if running; then
  pkill -TERM -f 'src/server/index\.ts'
  sleep 2
fi
if running; then
  pkill -KILL -f 'src/server/index\.ts'
  # A forced stop cannot free its own lock; free it here when it is this Mac's.
  node -e 'const fs = require("fs"), os = require("os"); try { const l = JSON.parse(fs.readFileSync("data/server.lock", "utf8")); if (l.host.toLowerCase() === os.hostname().toLowerCase()) fs.unlinkSync("data/server.lock"); } catch {}'
fi
echo "The dashboard has stopped."
sleep 2
