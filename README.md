# VaaniDesk

VaaniDesk is Real Time voice AI assistant designed to help small businesses and field teams in India complete operational tasks hands free. Powered by Google Gemini Live, it enables users to speak naturally in regional Indian languages and mixed language conversations, rather than navigating complex forms or typing into fragmented software systems.

> **Cloud hosting was decommissioned on 2026-12-17. There is no live demo.** VaaniDesk was built for a hackathon. The
> website and backend are offline, and the Google Cloud projects behind them are scheduled for deletion. This
> repository is kept as a local project and portfolio piece: watch the recording
> ([VaaniDesk-Demo-v2.mp4](VaaniDesk-Demo-v2.mp4)) or [run it locally](#quick-start), free of charge and without a
> Google Cloud account.

## Project status

**Implemented** means the code is in this repository. **Available now** means it works after a local setup, with no cloud
account and no cost. All business data is fictional sample data ("Sharma Traders"), and no courier, customer, supplier
or supervisor is ever contacted.

| Feature | Implemented | Available now |
| ------- | ----------- | ------------- |
| Dashboard, inventory, dispatches, tickets, supervisor and knowledge pages | Yes | Yes |
| Recorded sample conversations in Marathi, Hindi and English (`/assistant`) | Yes | Yes. They are recordings, not live AI |
| Live assistant, typed (`/assistant/live`, offline mode) | Yes | Yes. A rule-based stand-in replies in English; it is not Gemini. Off by default, see [Try the assistant offline](#try-the-assistant-offline) |
| Live voice assistant with Gemini Live and function calling (13 backend tools) | Yes | **No.** Needs your own Google Cloud project with billing; every session is billed |
| Read-back and explicit confirmation before any assistant write | Yes | Yes, in offline mode |
| Document search with citations (local keyword search, not Gemini) | Yes | Yes |
| New dispatches, dispatch status changes and new tickets, saved by the backend | Yes | Yes, in a local JSON file |
| Stock adjustments, ticket updates and escalation decisions made on their pages | Simulated | Simulated, in the current browser tab only |
| Handoff to a person, outbound webhooks | Yes | Saved locally; nothing is sent unless you configure a webhook URL |
| Public website and hosted backend | Yes, in December 2026 | **No.** Shut down on 2026-12-17 |
| Firestore, Gemini Embeddings, Vertex AI Vector Search, CRM/ERP connectors, offline PWA | No | No |

**What was tested with real Gemini.** On 2026-12-07 the hosted backend ran a real Gemini Live session in English: Gemini
called the stock lookup tool by itself and answered aloud. Voice reorders with spoken confirmation, Hindi and Marathi
replies, and interrupting a reply are built and tested offline, but were not verified with real Gemini. Details:
[docs/final-hackathon-readiness.md](docs/final-hackathon-readiness.md).

## Tech stack

| Layer    | Technology                                                                 |
| -------- | -------------------------------------------------------------------------- |
| Frontend | Next.js 16 (App Router), React 19, TypeScript, Tailwind CSS 4, shadcn/ui, PWA |
| Backend  | Python 3.12+, FastAPI, WebSockets (uvicorn), Pydantic v2, pydantic-settings |
| Data     | Local JSON file; typed sample dataset                                       |
| AI       | Gemini Live on Vertex AI with function calling *(optional, billed, off by default)* |
| Cloud    | None now. Until 2026-12-17: Vercel, Cloud Run, Cloud Storage, Secret Manager |

## Repository layout

```
vaanidesk/
├── frontend/      Next.js PWA (see docs/architecture.md#frontend)
├── backend/       FastAPI service (see docs/architecture.md#backend)
├── docs/          Setup and architecture documentation
├── scripts/       setup.sh, dev.sh, check.sh
└── .gitignore
```

## Quick start

Prerequisites: **Node.js 20.9+** (24 recommended, see `.nvmrc`), **npm**, **Python 3.12+**.

```bash
git clone https://github.com/VaishnaviMantri09/VaaniDesk-AI.git
cd VaaniDesk-AI
./scripts/setup.sh   # creates backend/.venv, installs all deps, creates local env files
./scripts/dev.sh     # runs backend on :8000 and frontend on :3000 (Ctrl+C stops both)
```

Then open:

- Frontend: http://localhost:3000 (landing page) and http://localhost:3000/dashboard (app)
- Live assistant: http://localhost:3000/assistant/live (off by default, see below)
- Backend connectivity: http://localhost:8000/health should return `{"status":"ok"}`
- Backend API docs: http://localhost:8000/docs

Full step-by-step instructions (including manual setup without the scripts) are in
[docs/setup.md](docs/setup.md).

### Try the assistant offline

Stop `dev.sh`, then start it again with the free typed stand-in switched on:

```bash
LIVE_VOICE_ENABLED=true LIVE_VOICE_MODE=offline ./scripts/dev.sh
```

Open http://localhost:3000/assistant/live and type `How many exhaust fans do we have?`. The stand-in makes no network
calls and costs nothing. `LIVE_VOICE_MODE=gemini` is different: it opens billed Gemini sessions in the Google Cloud project you
configure.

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

The hosted demo ran in December 2026 and was shut down on 2026-12-17. Nothing is deployed now. This is how it worked, for reference:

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

The deployment script and the Vercel and Cloud Build ignore files were removed when the project was decommissioned. They
remain in the Git history (commit `99cdd73`). The `backend/Dockerfile` is kept and runs on any container host.

## Health endpoints

| Service  | Endpoint                 | Purpose                                         |
| -------- | ------------------------ | ----------------------------------------------- |
| Backend  | `GET /health`            | Liveness probe                                  |
| Backend  | `GET /api/v1/health`     | Service name, version, environment, uptime      |
| Backend  | `WS /api/v1/health/ws`   | Verifies WebSocket transport end to end         |
| Frontend | `GET /api/health`        | Liveness probe for the frontend container       |

## Documentation

- [docs/setup.md](docs/setup.md) — prerequisites, every setup command, configuration reference, verification, troubleshooting
- [docs/architecture.md](docs/architecture.md) — structure, layering conventions, rendering model, how the hosted demo ran, roadmap
- [docs/final-hackathon-readiness.md](docs/final-hackathon-readiness.md) — historical: what was tested and shown on 2026-12-07
- [docs/demo-readiness.md](docs/demo-readiness.md) — historical: the earlier status of 2026-12-06 and a free offline rehearsal
- [docs/voice-tool-call-diagnosis.md](docs/voice-tool-call-diagnosis.md) — historical: diagnosis of the first Gemini voice test, which called no tools
