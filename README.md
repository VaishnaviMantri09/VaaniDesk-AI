# VaaniDesk

VaaniDesk is Real Time voice AI assistant designed to help small businesses and field teams in India complete operational tasks hands free. Powered by Google Gemini Live, it enables users to speak naturally in regional Indian languages and mixed language conversations, rather than navigating complex forms or typing into fragmented software systems.

> **Decommissioned on 2026-12-17. There is no live demo.** VaaniDesk was a hackathon project. Its hosted website and
> backend are offline. The source code, documentation and recorded demo ([VaaniDesk-Demo-v2.mp4](VaaniDesk-Demo-v2.mp4))
> are kept here as a portfolio project, and it still [runs locally](#quick-start).

> **Status: Phase 1, Milestone 9 — knowledge base.** Design system, responsive app shell, a
> typed, read-only sample dataset (fictional business "Sharma Traders") served through an async
> data-access layer, an interactive `/assistant` workspace that **replays recorded sample
> conversations** (Marathi, Hindi, English) through a simulated voice session, an operations
> dashboard at `/dashboard` whose figures are all derived from that dataset, an inventory module
> at `/inventory` (search, filters, product pages and **simulated** stock adjustments), a
> dispatch module at `/dispatches` (search, filters, dispatch pages with a lifecycle view and
> **simulated** status changes), a support ticket queue at `/tickets` (search, filters, ticket
> pages, **simulated** status changes and owner assignments, with resolution blocked while an
> escalation awaits a supervisor), and a supervisor escalation queue at `/supervisor` (search,
> filters, escalation pages and **simulated** acknowledge, resolve and dismiss decisions, made by the
> signed-in sample owner, on behalf of the assigned supervisor where needed), and a **read-only**
> knowledge base at `/knowledge` (search, category and owner filters, SOP pages with linkable sections,
> and the recorded conversations whose answers cite each SOP; review status is shown as not tracked
> because the sample SOPs record no review dates). Simulated changes live only in the current browser
> tab. Built on the Phase 0 scaffold. No microphone access, audio, Gemini
> integration or real mutations yet; all operational data is sample data, and every assistant
> action, stock adjustment, dispatch status change, ticket update and escalation decision is
> labelled as simulated. No courier, customer, supervisor, team member or warehouse is ever
> contacted.

## Tech stack

| Layer    | Technology                                                                 |
| -------- | -------------------------------------------------------------------------- |
| Frontend | Next.js 16 (App Router), React 19, TypeScript, Tailwind CSS 4, shadcn/ui, PWA |
| Backend  | Python 3.12+, FastAPI, WebSockets (uvicorn), Pydantic v2, pydantic-settings |
| Data     | Google Cloud Firestore *(planned)*                                          |
| AI       | Gemini Multimodal Live API, function calling, Gemini Embeddings, Vertex AI Vector Search *(planned)* |
| Cloud    | Cloud Run, Cloud Storage, Secret Manager *(hosted demo, decommissioned)*    |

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

- Frontend: http://localhost:3000 (landing page) and http://localhost:3000/dashboard (app)
- Live assistant: http://localhost:3000/assistant/live (talks to the backend over a WebSocket)
- Backend connectivity: http://localhost:8000/health should return `{"status":"ok"}`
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
| Frontend tests (Vitest)      | `cd frontend && npm test`                                     |
| Frontend lint / types / build | `cd frontend && npm run lint && npm run typecheck && npm run build` |

## Hosted demo (decommissioned)

The hosted demo ran in December 2026 and was shut down on 2026-12-17. Nothing is deployed now. This is how it worked:

| Part     | What it ran on                                                                             |
| -------- | ------------------------------------------------------------------------------------------ |
| Website  | Next.js on Vercel                                                                          |
| Backend  | FastAPI on Cloud Run (`us-central1`), 0 to 1 instance, 1 vCPU / 512 MiB                    |
| Data     | One JSON store in a private Cloud Storage bucket, mounted at `/data`                       |
| Passcode | Secret Manager                                                                             |
| Voice    | Gemini Live on Vertex AI                                                                   |

**Security model.** Locally, the demo routes and live voice answer this computer only, with no passcode. Deployed
(`ENVIRONMENT=production`), every data route and the live socket require the passcode (`X-VaaniDesk-Passcode`
header; inside the WebSocket subprotocol list for the socket, since browsers cannot set socket headers); with no
passcode configured they refuse everyone. 10 wrong passcodes from one address in 10 minutes block that address for
10 minutes. Browser origins are limited to the configured site (CORS plus an Origin check on the socket), but the
passcode is the real gate. `/docs` is off in production. `DEMO_OPEN_ACCESS=true` turns the passcode off entirely;
the Origin check and the Gemini session caps still apply.

**Cost controls.** Cloud Run scaled to zero when idle. Gemini was limited to one session at a time, 180 s each, at
most 10 sessions per hour and 30 per day across all users (counted in the bucket, so restarts did not reset them),
and nothing reached Gemini until the page's **Start Gemini session** button was pressed. A budget alert emailed the
billing admins; it did not stop spending. Estimated cost at the time: about ₹7–11 for a complete 3-minute voice
session, and about ₹0–10 per month idle.

**Deploying it again** would need a new Google Cloud project with billing enabled, and would cost money.
[scripts/deploy-backend.sh](scripts/deploy-backend.sh) is kept for reference. It refuses to run unless you name the
project and the site, and confirm the cost; see its header.

## Health endpoints

| Service  | Endpoint                 | Purpose                                         |
| -------- | ------------------------ | ----------------------------------------------- |
| Backend  | `GET /health`            | Liveness probe (Cloud Run)                      |
| Backend  | `GET /api/v1/health`     | Service name, version, environment, uptime      |
| Backend  | `WS /api/v1/health/ws`   | Verifies WebSocket transport end to end         |
| Frontend | `GET /api/health`        | Liveness probe for the frontend container       |

## Documentation

- [docs/demo-readiness.md](docs/demo-readiness.md) — **start here for the demo:** what is real, local demo or
  missing; the paid Gemini voice test procedure; the demo script; claims to keep labelled "planned"
- [docs/setup.md](docs/setup.md) — prerequisites, every setup command, configuration reference, verification, troubleshooting
- [docs/architecture.md](docs/architecture.md) — structure, layering conventions, rendering model, deployment notes, roadmap
