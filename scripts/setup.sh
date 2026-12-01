#!/usr/bin/env bash
# One-time local setup: backend virtualenv + dependencies, frontend dependencies,
# and local env files copied from the .env.example templates (existing files are kept).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PYTHON="${PYTHON:-python3}"

echo "==> Checking toolchain"
"$PYTHON" -c 'import sys; sys.exit(0 if sys.version_info >= (3, 12) else "Python 3.12+ required (override with PYTHON=/path/to/python)")'
node -e 'const [maj, min] = process.versions.node.split(".").map(Number); process.exit(maj > 20 || (maj === 20 && min >= 9) ? 0 : 1)' \
  || { echo "Node.js 20.9+ required" >&2; exit 1; }

echo "==> Backend: virtualenv + dependencies"
cd "$ROOT/backend"
[ -d .venv ] || "$PYTHON" -m venv .venv
.venv/bin/python -m pip install --upgrade pip
.venv/bin/python -m pip install -e ".[dev]"
[ -f .env ] || { cp .env.example .env; echo "    created backend/.env"; }

echo "==> Frontend: dependencies"
cd "$ROOT/frontend"
npm ci
[ -f .env.local ] || { cp .env.example .env.local; echo "    created frontend/.env.local"; }

echo "==> Setup complete. Start both apps with: ./scripts/dev.sh"
