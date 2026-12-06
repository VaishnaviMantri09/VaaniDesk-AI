# Setup guide

Every command needed to install, configure, run, and verify VaaniDesk locally.
All paths are relative to the repository root (`vaanidesk/`) unless stated otherwise.

## 1. Prerequisites

| Tool    | Version            | Check              | Notes                                         |
| ------- | ------------------ | ------------------ | --------------------------------------------- |
| Node.js | 20.9+ (24 tested)  | `node -v`          | `.nvmrc` pins 24 — run `nvm use` if you use nvm |
| npm     | 10+ (11 tested)    | `npm -v`           | Ships with Node.js                            |
| Python  | 3.12+ (3.14 tested) | `python3 --version` | Override the interpreter with `PYTHON=/path/to/python3.12` |
| git     | any                | `git --version`    |                                               |

Not needed yet: `gcloud` CLI and a Google Cloud project (required once Firestore / Gemini / deployment land).

## 2. Automated setup (recommended)

```bash
./scripts/setup.sh
```

This script is safe to re-run. It:

1. Verifies Python ≥ 3.12 and Node.js ≥ 20.9.
2. Creates `backend/.venv` (if missing), upgrades pip, and runs `pip install -e ".[dev]"`.
3. Copies `backend/.env.example` → `backend/.env` (only if `.env` does not exist).
4. Runs `npm ci` in `frontend/`.
5. Copies `frontend/.env.example` → `frontend/.env.local` (only if it does not exist).

## 3. Manual setup (equivalent commands)

### Backend

```bash
cd backend
python3 -m venv .venv
.venv/bin/python -m pip install --upgrade pip
.venv/bin/python -m pip install -e ".[dev]"   # runtime + dev dependencies from pyproject.toml
cp .env.example .env
```

Optionally activate the virtualenv so you can drop the `.venv/bin/` prefix: `source .venv/bin/activate`.

### Frontend

```bash
cd frontend
npm ci                       # exact versions from package-lock.json
cp .env.example .env.local
```

## 4. Configuration reference

Configuration is environment-driven. **Never commit real values**: `.env`, `.env.local`, and
`.env.*` are git-ignored; only `*.example` templates are tracked.

### Backend — `backend/.env`

Loaded by `app/core/config.py` (pydantic-settings). Precedence: real environment variables >
`backend/.env` > defaults. On Cloud Run, set these as service environment variables; secrets come
from Secret Manager.

| Variable               | Default                 | Description                                                                 |
| ---------------------- | ----------------------- | --------------------------------------------------------------------------- |
| `APP_NAME`             | `VaaniDesk API`         | Service name reported by health endpoints and OpenAPI                       |
| `ENVIRONMENT`          | `local`                 | `local` \| `test` \| `staging` \| `production`. `staging`/`production` emit JSON logs; `production` disables `/docs` and `/openapi.json` |
| `LOG_LEVEL`            | `INFO`                  | `DEBUG` \| `INFO` \| `WARNING` \| `ERROR`                                   |
| `CORS_ALLOWED_ORIGINS` | `http://localhost:3000` | Comma-separated browser origins allowed to call the API                     |
| `GOOGLE_CLOUD_PROJECT` | *(empty)*               | GCP project ID — used by Firestore / Storage / Vertex AI clients (later phases) |
| `GOOGLE_CLOUD_REGION`  | `us-central1`           | GCP region for regional services                                            |

### Frontend — `frontend/.env.local`

| Variable                   | Default                 | Description                      |
| -------------------------- | ----------------------- | -------------------------------- |
| `NEXT_PUBLIC_API_BASE_URL` | `http://localhost:8000` | Backend base URL, no trailing slash |

`NEXT_PUBLIC_*` values are **inlined into the browser bundle at build time**. Restart `npm run dev`
after changing them, rebuild for each deployed environment, and never put secrets in them.

### Project level — `.env` (repo root, optional)

`GCP_PROJECT_ID`, `GCP_REGION` — reserved for deployment tooling (`gcloud`, future scripts). Not
read by either application.

## 5. Running locally

### Both apps together

```bash
./scripts/dev.sh
```

- Backend: http://localhost:8000 (auto-reload on code changes, Swagger UI at `/docs`)
- Frontend: http://localhost:3000 (Turbopack dev server with fast refresh)
- `Ctrl+C` stops both.
- Ports: `BACKEND_PORT=8001 FRONTEND_PORT=3001 ./scripts/dev.sh`. If you change them, update
  `CORS_ALLOWED_ORIGINS` in `backend/.env` and `NEXT_PUBLIC_API_BASE_URL` in `frontend/.env.local`.

### Separately (two terminals)

```bash
# Terminal 1 — backend
cd backend
.venv/bin/uvicorn app.main:app --reload --host 127.0.0.1 --port 8000

# Terminal 2 — frontend
cd frontend
npm run dev
```

### Production mode locally

```bash
# Backend: JSON logs, docs disabled
cd backend
ENVIRONMENT=production .venv/bin/uvicorn app.main:app --host 0.0.0.0 --port 8080

# Frontend: optimized build
cd frontend
npm run build
npm run start            # serves on :3000
```

## 6. Verifying the installation

With `./scripts/dev.sh` running:

```bash
curl http://localhost:8000/health
# {"status":"ok"}

curl http://localhost:8000/api/v1/health
# {"status":"ok","service":"VaaniDesk API","version":"0.1.0","environment":"local","uptime_seconds":…,"timestamp":"…"}

curl -i -H "Origin: http://localhost:3000" http://localhost:8000/api/v1/health | grep -i access-control-allow-origin
# access-control-allow-origin: http://localhost:3000

curl http://localhost:3000/api/health
# {"status":"ok"}

curl http://localhost:3000/manifest.webmanifest
# {"id":"/","name":"VaaniDesk",…}
```

WebSocket check (uses the `websockets` package already installed with uvicorn):

```bash
backend/.venv/bin/python -c 'import asyncio, websockets
async def main():
    async with websockets.connect("ws://localhost:8000/api/v1/health/ws") as ws:
        print(await ws.recv())
asyncio.run(main())'
# {"status":"ok","service":"VaaniDesk API",…}
```

In the browser, http://localhost:3000/settings should show the **Backend API** card (under
**System status**) with an **Online**
badge, service name, version, and environment. **Unreachable** means the backend is not running,
`NEXT_PUBLIC_API_BASE_URL` is wrong, or the frontend origin is missing from `CORS_ALLOWED_ORIGINS`.

## 7. Quality checks

```bash
./scripts/check.sh
```

Runs, and stops at the first failure:

| Step                 | Command (run in the app directory)    |
| -------------------- | ------------------------------------- |
| Backend lint         | `.venv/bin/ruff check .`              |
| Backend format check | `.venv/bin/ruff format --check .` (fix with `ruff format .`) |
| Backend types        | `.venv/bin/mypy app tests` (strict)   |
| Backend tests        | `.venv/bin/pytest`                    |
| Frontend lint        | `npm run lint`                        |
| Frontend types       | `npm run typecheck`                   |
| Frontend build       | `npm run build`                       |

## 8. Adding dependencies

- **Backend:** add the package to `dependencies` (or `[project.optional-dependencies].dev`) in
  `backend/pyproject.toml`, then run `.venv/bin/python -m pip install -e ".[dev]"`.
- **Frontend:** `cd frontend && npm install <package>` (or `npm install -D <package>` for tooling).
- **shadcn/ui components:** `cd frontend && npx shadcn@latest add <component>` — files land in
  `src/components/ui/`.

## 9. How this project was scaffolded

Recorded for reproducibility. You do not need to run these; the output is committed.

```bash
mkdir -p vaanidesk/{backend/app/{core,api/routes,services,schemas},backend/tests,docs,scripts}
cd vaanidesk && git init && git branch -m main

# Backend
cd backend
python3 -m venv .venv
.venv/bin/pip install --upgrade pip
.venv/bin/pip install fastapi "uvicorn[standard]" pydantic pydantic-settings pytest httpx2 ruff mypy
# pyproject.toml written by hand with lower bounds matching the installed versions, then:
.venv/bin/pip install -e ".[dev]"
cd ..

# Frontend
npx create-next-app@16.4.6 frontend --ts --tailwind --eslint --app --src-dir \
  --import-alias "@/*" --use-npm --disable-git --no-agent-feedback --yes
cd frontend
npx shadcn@4.23.1 init -d --no-monorepo button card badge   # base-nova preset (Base UI), neutral
npm pkg set name=vaanidesk-frontend scripts.typecheck="next typegen && tsc --noEmit" engines.node=">=20.9"
```

Post-scaffold changes: removed create-next-app sample assets and README, merged
`frontend/.gitignore` into the root `.gitignore` (its `.env*` rule would have ignored
`.env.example`), fixed a self-referencing `--font-sans` variable written by `shadcn init`,
and generated placeholder brand icons (`public/icons/*`, `src/app/apple-icon.png`, `src/app/favicon.ico`).

## 10. Troubleshooting

| Symptom | Fix |
| ------- | --- |
| `Address already in use` on 8000/3000 | Find the process: `lsof -nP -iTCP:8000 -sTCP:LISTEN`, stop it, or use `BACKEND_PORT`/`FRONTEND_PORT` |
| Status card shows **Unreachable** | Confirm `curl localhost:8000/health` works; check `NEXT_PUBLIC_API_BASE_URL` and `CORS_ALLOWED_ORIGINS`; restart `npm run dev` after editing `.env.local` |
| `Python 3.12+ required` | Install a newer Python and run `PYTHON=/path/to/python3.12 ./scripts/setup.sh` (delete `backend/.venv` first if it was created with an older Python) |
| `ModuleNotFoundError: app` | Run uvicorn/pytest from inside `backend/`, or reinstall with `pip install -e ".[dev]"` |
| `frontend/AGENTS.md` reappears after deleting it | Expected — `next dev` regenerates it. It points coding agents at the version-matched docs in `node_modules/next/dist/docs/`. Keep it committed |
| `npm warn deprecated eslint@9…` | Known. `eslint-config-next` 16.4 plugins do not yet support ESLint 10; upgrade when they do |
