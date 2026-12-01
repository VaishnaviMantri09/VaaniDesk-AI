# Architecture

## System overview

```
                       HTTPS (REST)  /  WSS (real-time audio, planned)
┌──────────────────────┐        ┌───────────────────────────────┐
│  Browser / PWA       │ ─────▶ │  Backend — FastAPI (Cloud Run) │
│  Next.js frontend    │ ◀───── │  REST + WebSocket endpoints     │
│  (Cloud Run)         │        └──────────────┬────────────────┘
└──────────────────────┘                       │ (planned)
                                               ├─▶ Gemini Multimodal Live API  (voice sessions, function calling)
                                               ├─▶ Gemini Embeddings + Vertex AI Vector Search  (RAG)
                                               ├─▶ Cloud Firestore  (application data)
                                               ├─▶ Cloud Storage  (files, recordings)
                                               └─▶ Secret Manager → env vars  (credentials)
```

The browser talks only to our backend; it never holds Google credentials. The backend owns all
Google Cloud and Gemini access, so API keys and service accounts stay server-side.

**Implemented in Phase 0:** both applications, configuration, logging, health checks
(HTTP + WebSocket), CORS, PWA manifest, tooling. Everything marked *planned* is not implemented.

## Backend

```
backend/
├── pyproject.toml          dependencies + ruff / mypy (strict) / pytest config
├── app/
│   ├── __init__.py         __version__ (single source of truth, read by pyproject)
│   ├── main.py             create_app() factory: logging, CORS, routers, lifespan
│   ├── core/
│   │   ├── config.py       Settings (pydantic-settings) + cached get_settings()
│   │   └── logging.py      text logs locally, JSON (Cloud Logging) when deployed
│   ├── api/
│   │   ├── deps.py         shared FastAPI dependencies (SettingsDep)
│   │   ├── router.py       /api/v1 aggregator — register feature routers here
│   │   └── routes/         one module per feature (transport layer)
│   ├── services/           business logic, framework-agnostic
│   └── schemas/            Pydantic request/response models
└── tests/                  pytest; conftest provides `settings` and `client` fixtures
```

### Layering rules

| Layer             | Responsibility                                               | May import          |
| ----------------- | ------------------------------------------------------------ | ------------------- |
| `api/routes/`     | HTTP/WebSocket transport: parse input, call a service, return a schema. Keep thin. | services, schemas, deps |
| `services/`       | Business logic. Shared by HTTP and WebSocket handlers.       | schemas, core       |
| `schemas/`        | Pydantic models for the API contract.                        | —                   |
| `core/`           | Cross-cutting config and logging.                            | —                   |

When the first Google Cloud integration lands, put SDK client construction in a dedicated module
(e.g. `app/clients/firestore.py`), expose it through a dependency in `api/deps.py`, and call it from
services. That keeps routes testable with `app.dependency_overrides`.

### Adding an endpoint

1. Schema in `app/schemas/<feature>.py`.
2. Logic in `app/services/<feature>.py`.
3. Router in `app/api/routes/<feature>.py` (`APIRouter(prefix="/<feature>", tags=["<feature>"])`).
4. Register it in `app/api/router.py`.
5. Tests in `tests/test_<feature>.py` using the `client` fixture.

### Configuration

- `Settings` in `app/core/config.py` is the single source of configuration. Precedence:
  environment variables > `backend/.env` > defaults. The `.env` path is anchored to `backend/`, so
  the working directory does not matter.
- Inject with `settings: SettingsDep` in route handlers; override in tests via
  `app.dependency_overrides[get_settings]`.
- Secrets: add fields typed as `pydantic.SecretStr` with no default. On Cloud Run, map Secret
  Manager secrets to environment variables (`gcloud run deploy --set-secrets=…`). Never hardcode
  keys or commit `.env`.

### Health checks

| Endpoint              | Use                                                                 |
| --------------------- | ------------------------------------------------------------------- |
| `GET /health`         | Liveness. Cheap, unversioned, dependency-free. Point Cloud Run probes here. |
| `GET /api/v1/health`  | Diagnostic: name, version, environment, uptime, timestamp.          |
| `WS /api/v1/health/ws`| Sends one health payload, then closes (code 1000). Verifies the WebSocket stack through proxies and load balancers. |

Cloud Run reserves some URL paths ending in `z` (such as `/healthz`), which is why the probe is `/health`.
Dependency checks (Firestore reachability, etc.) belong in `services/health.py` once those
dependencies exist. Keep them out of the liveness probe.

### Logging

`configure_logging()` installs one root handler and routes uvicorn's loggers through it.
`ENVIRONMENT=staging|production` emits one JSON object per line with `severity`, `message`,
`logger`, and `time`, which Cloud Logging parses into structured entries with correct severity.

## Frontend

```
frontend/
├── next.config.ts          Cache Components + Partial Prefetching, security headers
├── components.json         shadcn/ui config (base-nova preset, Base UI primitives, lucide icons)
├── public/icons/           PWA icons (192, 512, maskable 512) — placeholders
└── src/
    ├── app/
    │   ├── layout.tsx      root layout: fonts, metadata, viewport/theme color, SiteHeader
    │   ├── page.tsx        home page
    │   ├── manifest.ts     PWA web app manifest (/manifest.webmanifest)
    │   ├── api/health/     frontend liveness route
    │   ├── favicon.ico, apple-icon.png
    │   └── globals.css     Tailwind v4 + shadcn theme tokens
    ├── components/
    │   ├── ui/             shadcn/ui primitives (generated via `npx shadcn add`)
    │   ├── layout/         app shell (SiteHeader)
    │   └── system/         infrastructure UI (BackendStatus)
    └── lib/
        ├── site.ts         app identity shared by metadata + manifest
        ├── env.ts          browser-exposed config (NEXT_PUBLIC_*)
        ├── utils.ts        cn() class merging helper
        └── api/            typed backend client: client.ts (apiFetch, ApiError) + one module per resource
```

### Component conventions

- `components/ui/` holds generated shadcn primitives. Prefer composing or wrapping them over
  editing them, so `npx shadcn add` updates stay easy.
- Feature UI goes in `components/<feature>/` (for example `components/voice/` when the voice session
  UI is built). Shared app chrome stays in `components/layout/`.
- Server Components by default. Add `"use client"` only to leaf components that need state,
  effects, or browser APIs (microphone, WebSocket).
- Backend calls go through `lib/api/`. Add one module per backend resource with types that mirror
  the backend schemas, as `lib/api/health.ts` does.

### Rendering model (Next.js 16.4)

`cacheComponents` and `partialPrefetching` are enabled (the create-next-app 16.4 defaults). Data
fetching is dynamic by default; opt into caching with the `use cache` directive. Next.js serves a
prerendered static shell and streams dynamic parts. The route segment configs `dynamic`,
`revalidate`, `fetchCache`, `dynamicParams`, and `runtime` fail the build in this mode. Use
`use cache` / `cacheLife` and `<Suspense>` instead (see `01-app/02-guides/migrating-to-cache-components.md`).
These APIs differ from older Next.js versions, so read the version-matched docs in
`frontend/node_modules/next/dist/docs/` before using a Next.js API (`frontend/AGENTS.md` says the
same for coding agents).

### PWA

- Web app manifest (`app/manifest.ts`), 192/512/maskable icons, `theme-color`, and Apple web-app
  metadata are in place. Together with HTTPS, that is enough for installability.
- **No service worker yet, on purpose.** VaaniDesk needs a live connection, and a no-op worker adds
  update and caching risk without benefit. Add one when there is a concrete need: Web Push
  (see the Next.js PWA guide in the bundled docs), offline shell caching (Serwist), or
  connectivity-aware UI (Next.js `useOffline`, experimental).
- Placeholder icons were generated programmatically. Replace `public/icons/*`,
  `src/app/apple-icon.png`, and `src/app/favicon.ico` with final brand assets.

## Security baseline

- Secrets only on the backend, sourced from Secret Manager. `NEXT_PUBLIC_*` values are public.
- CORS allowlist via `CORS_ALLOWED_ORIGINS`. **CORS does not apply to WebSockets.** Real-time
  endpoints must validate the `Origin` header (and authenticate) themselves.
- Frontend sends `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, and
  `Referrer-Policy: strict-origin-when-cross-origin`, and drops `X-Powered-By`.
- API docs (`/docs`, `/openapi.json`) are disabled when `ENVIRONMENT=production`.

## Deployment notes (Cloud Run, planned)

- Two Cloud Run services: `vaanidesk-backend` and `vaanidesk-frontend`.
- Backend container: `uvicorn app.main:app --host 0.0.0.0 --port $PORT` (Cloud Run injects `PORT`).
- Frontend container: add `output: "standalone"` to `next.config.ts` together with the Dockerfile,
  and run `node server.js`. `NEXT_PUBLIC_API_BASE_URL` must be set **at image build time**.
- WebSockets on Cloud Run are subject to the service's request timeout (configurable up to 60
  minutes). Long voice sessions need reconnect handling on the client.
- Probes: backend `/health`, frontend `/api/health`.

## Roadmap (integration points)

| Capability                     | Where it plugs in                                                    |
| ------------------------------ | -------------------------------------------------------------------- |
| Gemini Multimodal Live (voice) | Backend WebSocket route proxying browser audio ↔ Live API session; frontend `components/voice/` |
| Gemini function calling        | Backend `services/` tool implementations invoked by the Live session |
| Embeddings + Vector Search RAG | Backend service for ingestion + retrieval; GCS for source documents |
| Firestore                      | Backend client module + repositories, injected via `api/deps.py`    |
| Auth                           | To be decided (e.g. Firebase Auth / Identity Platform); enforce on HTTP and WS |
