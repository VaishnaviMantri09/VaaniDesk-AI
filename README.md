# VaaniDesk

VaaniDesk is Real Time voice AI assistant designed to help small businesses and field teams in India complete operational tasks hands free. Powered by Google Gemini Live, it enables users to speak naturally in regional Indian languages and mixed language conversations, rather than navigating complex forms or typing into fragmented software systems.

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
| Deploy backend (Cloud Run, billed) | `./scripts/deploy-backend.sh` (passcode-protected; see the script header) |

## Live demo deployment

| Part     | Where                                                                                     |
| -------- | ----------------------------------------------------------------------------------------- |
| Website  | https://vaanidesk-gamma.vercel.app (Vercel project `vaanidesk`, personal Hobby team)        |
| Backend  | https://vaanidesk-api-a725jtsckq-uc.a.run.app (Cloud Run `vaanidesk-api`, `us-central1`, project `gen-lang-client-0036197297`) |
| Data     | `gs://gen-lang-client-0036197297-vaanidesk-demo-data/store.json` (private bucket, mounted at `/data`) |
| Passcode | Secret Manager `vaanidesk-demo-passcode`. Read it with `gcloud secrets versions access latest --secret vaanidesk-demo-passcode` |

**For judges:** open the website, choose **Open VaaniDesk** (or go to `/dashboard`), then use any page. No
passcode is needed: the deployed backend runs with `DEMO_OPEN_ACCESS=true`. For voice, open **Assistant**, press **Start talking**, then
**Start Gemini session**, allow the microphone, and tap the microphone button to speak (tap again to send) or
type. A session lasts at most 3 minutes; only one runs at a time.

**Security model.** Locally nothing changes: the demo routes and live voice answer this computer only, with no
passcode. Deployed (`ENVIRONMENT=production`), every data route and the live socket require the passcode
(`X-VaaniDesk-Passcode` header; inside the WebSocket subprotocol list for the socket, since browsers cannot set
socket headers); with no passcode configured they refuse everyone. 10 wrong passcodes from one address in 10
minutes block that address for 10 minutes. Browser origins are limited to the Vercel site (CORS plus an Origin
check on the socket), but the passcode is the real gate. `/docs` is off in production.
`DEMO_OPEN_ACCESS=true` turns the passcode off entirely (anyone on the Vercel site gets in; the Origin check and
the Gemini session caps below still apply). Deploy with `DEMO_OPEN_ACCESS=true ./scripts/deploy-backend.sh`.

**Cost controls.** Cloud Run: 0 to 1 instance (scales to zero when idle), 1 vCPU / 512 MiB. Gemini: one session
at a time, 180 s each, at most 10 sessions per hour and 30 per day across all users (counted in the bucket, so
restarts do not reset them), and nothing reaches Gemini until the page's **Start Gemini session** button is
pressed. Budget alert "VaaniDesk demo": ₹1,000 per month, emails billing admins at 50/75/90/100%. **A budget
alert does not stop spending.** Each backend log line `Gemini usage: …` records a turn's token counts.

| Estimate (Dec 2026; measured tokens × published list prices, check the Billing page) | Cost |
| --- | --- |
| Idle (scaled to zero; bucket, one secret, 3 images) | about ₹0–10 per month |
| One complete 3-minute Gemini voice session (about 6–8 turns) | about ₹7–11 (short: ₹3; worst case about ₹20) |
| 10 / 50 / 100 sessions | about ₹70–110 / ₹350–550 / ₹700–1,100 |
| Daily maximum allowed by the caps (30 sessions) | about ₹300 typical, ₹600 worst case |

**Emergency stop** (stops all new Gemini spending in about 30 seconds; the site keeps working without voice):

```bash
gcloud run services update vaanidesk-api --region us-central1 --project gen-lang-client-0036197297 \
  --update-env-vars LIVE_VOICE_ENABLED=false
# Turn voice back on: same command with LIVE_VOICE_ENABLED=true.
# Shut the backend down completely (website then shows "could not reach the backend"):
gcloud run services delete vaanidesk-api --region us-central1 --project gen-lang-client-0036197297
```

**Redeploy / change / roll back.**

- Backend code: `./scripts/deploy-backend.sh` (rebuilds with Cloud Build; keeps the passcode, bucket and budget).
  `LIVE_VOICE_MODE=offline ./scripts/deploy-backend.sh` deploys the free typed stand-in for testing.
- Settings only (no rebuild): `gcloud run services update vaanidesk-api --region us-central1 --update-env-vars
  LIVE_VOICE_MAX_SESSIONS_PER_DAY=40` (any variable from `backend/.env.example`).
- New passcode: `DEMO_PASSCODE='…' ./scripts/deploy-backend.sh` (adds a secret version and redeploys).
- Backend rollback: `gcloud run revisions list --service vaanidesk-api --region us-central1`, then
  `gcloud run services update-traffic vaanidesk-api --region us-central1 --to-revisions REVISION=100`.
- Frontend: `cd frontend && npx vercel deploy --prod` (uses the Vercel production variable
  `NEXT_PUBLIC_API_BASE_URL`; a change to it needs a redeploy). Rollback: `npx vercel rollback` (previous
  production deployment) or `npx vercel rollback <deployment-id>`.
- Remove everything: delete the Cloud Run service, the bucket, the secret, the `vaanidesk-backend` service
  account, the `cloud-run-source-deploy` Artifact Registry repository and the budget.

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
