# VaaniDesk

Voice-first AI assistant built on Google Gemini.

> **Status: Phase 0 — project scaffold.** Both applications run locally with health checks,
> configuration, and tooling in place. No Gemini integration or business features yet.

## Tech stack

| Layer    | Technology                                                                 |
| -------- | -------------------------------------------------------------------------- |
| Frontend | Next.js 16 (App Router), React 19, TypeScript, Tailwind CSS 4, shadcn/ui, PWA |
| Backend  | Python 3.12+, FastAPI, WebSockets (uvicorn), Pydantic v2, pydantic-settings |
| Data     | Google Cloud Firestore *(planned)*                                          |
| AI       | Gemini Multimodal Live API, function calling, Gemini Embeddings, Vertex AI Vector Search *(planned)* |
| Cloud    | Cloud Run, Cloud Storage, Secret Manager *(planned)*                        |

## Repository layout

```
vaanidesk/
├── frontend/      Next.js PWA (see docs/architecture.md#frontend)
├── backend/       FastAPI service (see docs/architecture.md#backend)
├── docs/          Setup and architecture documentation
├── scripts/       setup.sh, dev.sh, check.sh
├── .env.example   Project-level GCP settings for deployment tooling
└── .gitignore
```

## Quick start

Prerequisites: **Node.js 20.9+** (24 recommended, see `.nvmrc`), **npm**, **Python 3.12+**.

```bash
cd vaanidesk
./scripts/setup.sh   # creates backend/.venv, installs all deps, creates local env files
./scripts/dev.sh     # runs backend on :8000 and frontend on :3000 (Ctrl+C stops both)
```

Then open:

- Frontend: http://localhost:3000 — the **Backend API** card should show **Online**
- Backend API docs: http://localhost:8000/docs

Full step-by-step instructions (including manual setup without the scripts) are in
[docs/setup.md](docs/setup.md).

## Common commands

| Task                         | Command                                                       |
| ---------------------------- | ------------------------------------------------------------- |
| Install everything           | `./scripts/setup.sh`                                          |
| Run both apps (dev)          | `./scripts/dev.sh`                                            |
| All quality checks           | `./scripts/check.sh`                                          |
| Backend only (dev)           | `cd backend && .venv/bin/uvicorn app.main:app --reload --port 8000` |
| Backend tests                | `cd backend && .venv/bin/pytest`                              |
| Backend lint / format / types | `cd backend && .venv/bin/ruff check . && .venv/bin/ruff format . && .venv/bin/mypy app tests` |
| Frontend only (dev)          | `cd frontend && npm run dev`                                  |
| Frontend lint / types / build | `cd frontend && npm run lint && npm run typecheck && npm run build` |

## Health endpoints

| Service  | Endpoint                 | Purpose                                         |
| -------- | ------------------------ | ----------------------------------------------- |
| Backend  | `GET /health`            | Liveness probe (Cloud Run)                      |
| Backend  | `GET /api/v1/health`     | Service name, version, environment, uptime      |
| Backend  | `WS /api/v1/health/ws`   | Verifies WebSocket transport end to end         |
| Frontend | `GET /api/health`        | Liveness probe for the frontend container       |

## Documentation

- [docs/setup.md](docs/setup.md) — prerequisites, every setup command, configuration reference, verification, troubleshooting
- [docs/architecture.md](docs/architecture.md) — structure, layering conventions, rendering model, deployment notes, roadmap
