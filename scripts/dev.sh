#!/usr/bin/env bash
# Runs the backend (uvicorn, auto-reload) and frontend (next dev) together.
# Ctrl+C stops both. Ports can be overridden: BACKEND_PORT=8001 FRONTEND_PORT=3001 ./scripts/dev.sh
# Note: if you change FRONTEND_PORT, add that origin to CORS_ALLOWED_ORIGINS in backend/.env.
# If you change BACKEND_PORT, update NEXT_PUBLIC_API_BASE_URL in frontend/.env.local.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BACKEND_PORT="${BACKEND_PORT:-8000}"
FRONTEND_PORT="${FRONTEND_PORT:-3000}"

if [ ! -x "$ROOT/backend/.venv/bin/uvicorn" ] || [ ! -d "$ROOT/frontend/node_modules" ]; then
  echo "Dependencies missing. Run ./scripts/setup.sh first." >&2
  exit 1
fi

backend_pid=""
frontend_pid=""
cleanup() {
  trap - INT TERM EXIT
  [ -n "$backend_pid" ] && kill "$backend_pid" 2>/dev/null || true
  [ -n "$frontend_pid" ] && kill "$frontend_pid" 2>/dev/null || true
  wait 2>/dev/null || true
}
trap cleanup INT TERM EXIT

(cd "$ROOT/backend" && exec .venv/bin/uvicorn app.main:app --reload --host 127.0.0.1 --port "$BACKEND_PORT") &
backend_pid=$!

(cd "$ROOT/frontend" && exec node_modules/.bin/next dev --port "$FRONTEND_PORT") &
frontend_pid=$!

echo "Backend:  http://localhost:$BACKEND_PORT  (docs: /docs)"
echo "Frontend: http://localhost:$FRONTEND_PORT"
wait
