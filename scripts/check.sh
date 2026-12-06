#!/usr/bin/env bash
# Runs every quality gate for both apps: lint, format check, type check, tests, production build.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

cd "$ROOT/backend"
echo "==> backend: ruff lint";     .venv/bin/ruff check .
echo "==> backend: ruff format";   .venv/bin/ruff format --check .
echo "==> backend: mypy";          .venv/bin/mypy app tests
echo "==> backend: pytest";        .venv/bin/pytest

cd "$ROOT/frontend"
echo "==> frontend: eslint";       npm run lint
echo "==> frontend: typecheck";    npm run typecheck
echo "==> frontend: tests";        npm test
echo "==> frontend: build";        npm run build

echo "==> All checks passed."
