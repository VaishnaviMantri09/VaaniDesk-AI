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
├── vitest.config.mts       unit tests (`npm test`): `@/` alias, `server-only` mapped to a no-op
├── components.json         shadcn/ui config (base-nova preset, Base UI primitives, lucide icons)
├── public/icons/           PWA icons (192, 512, maskable 512) — placeholders
└── src/
    ├── app/
    │   ├── layout.tsx      root layout: document, fonts, metadata, viewport/theme color
    │   ├── not-found.tsx   branded 404
    │   ├── (marketing)/    public site: layout (SiteHeader/SiteFooter) + landing page  →  /
    │   ├── (app)/          product: layout (SimulationSessionProvider + AppShell) + one folder per
    │   │                   module  →  /dashboard, /assistant, /inventory (+ /inventory/[productId]),
    │   │                   /dispatches (+ /dispatches/[dispatchId]), /tickets (+ /tickets/[ticketId]),
    │   │                   /knowledge (+ /knowledge/[articleId]), /supervisor (+ /supervisor/[escalationId]),
    │   │                   /settings
    │   ├── manifest.ts     PWA web app manifest (/manifest.webmanifest)
    │   ├── api/health/     frontend liveness route
    │   ├── favicon.ico, apple-icon.png
    │   └── globals.css     design system: tokens (colour, radius, shadow, layout), focus, reduced motion
    ├── components/
    │   ├── ui/             shadcn/ui primitives (generated via `npx shadcn add`)
    │   ├── layout/         app chrome: AppShell, AppSidebar, AppTopbar, MobileNav, MobileTabBar,
    │   │                   SidebarNav, NavigationItem, PageHeader, brand, workspace/user identity
    │   ├── shared/         reusable page building blocks: PageContainer, SectionHeader, IconButton,
    │   │                   ModulePlaceholder, SampleDataBadge, DatasetSummary, StatusBadge, StatTile,
    │   │                   SimulatedTag, dialog-surface (modal class names shared by every dialog),
    │   │                   dialog-form (FieldError, describedBy, inputClass, Arrow, firstVisible,
    │   │                   NoteField, useFlowFocus),
    │   │                   CustomerCard, RelatedLink
    │   ├── simulation/     the tab's simulated-change session: SimulationSessionProvider (four
    │   │                   ledgers + hooks) and SimulatedChangesNotice (counts + reset)
    │   ├── dashboard/      operations dashboard: DashboardView, KPI cards, attention list, overview
    │   │                   panels; DashboardLive (client) applies all four simulated-change ledgers
    │   ├── inventory/      inventory module: InventoryWorkspace, ProductList, ProductStockPanel,
    │   │                   ProductRelatedRecords (+ LiveProductRelatedRecords), StockAdjustmentDialog,
    │   │                   StockStatusBadge; StockAdjustmentsProvider and SimulatedAdjustmentsNotice
    │   │                   keep the Milestone 5 API on top of components/simulation
    │   ├── dispatches/     dispatch module: DispatchWorkspace, DispatchList, DispatchDetail,
    │   │                   DispatchStatusDialog, DispatchRelatedRecords, DispatchStatusBadge
    │   ├── tickets/        support tickets: TicketWorkspace, TicketList, TicketDetail (+ related
    │   │                   dispatches/products), TicketUpdateDialog (status / owner), TicketEscalations,
    │   │                   TicketOriginPanel, ticket badges
    │   ├── supervisor/     escalations: EscalationWorkspace, EscalationList, EscalationDetail,
    │   │                   EscalationSource, EscalationDecisionDialog, escalation badges
    │   ├── knowledge/      knowledge base (read only): KnowledgeWorkspace, KnowledgeList, ArticleBody,
    │   │                   ArticleFacts, ArticleCitations, SameCategoryArticles, article badges
    │   ├── voice/          voice assistant workspace (client): VoiceWorkspace, SessionSetup,
    │   │                   VoiceStage, Transcript, useVoiceReplay
    │   └── system/         infrastructure UI (BackendStatus, shown on /settings)
    └── lib/
        ├── site.ts         app identity shared by metadata, manifest and brand UI
        ├── navigation.ts   route registry (title, short label, description, icon) — single source
        │                   for sidebar, drawer, tab bar, topbar, page headers and page metadata
        ├── domain/         shared TypeScript domain types + pure business rules (no data, no I/O)
        ├── mock/           fictional sample records (read-only, server-only)
        ├── data/           async data-access layer: the only data import path for UI code
        ├── voice/          simulated voice session logic (pure): state machine, replay script,
        │                   display model, status copy
        ├── format.ts       display formatting (dates always in IST)
        ├── env.ts          browser-exposed config (NEXT_PUBLIC_*)
        ├── utils.ts        cn() class merging helper
        └── api/            typed backend client: client.ts (apiFetch, ApiError) + one module per resource
```

### Data layer (mock data architecture)

All operational data — workspace and team, customers, products, dispatches, support tickets,
knowledge articles, assistant conversations and supervisor escalations — comes from **one** set of
fictional records, so every module and the dashboard agree.

```
UI (pages, components) ──▶ lib/data/*  async access functions — the ONLY data import path for UI
                              │  today: reads lib/mock/*          later: calls lib/api/* (same signatures)
                              ▼
                           lib/mock/*  fictional records (read-only, `server-only`)
lib/domain/*  types + pure rules (stock status, delayed, open, summaries) used by every layer
```

- **Boundary.** ESLint (`no-restricted-imports`) rejects any `lib/mock` import outside `lib/data`
  and `lib/mock`. Both folders also `import "server-only"`, so the build fails if a client
  component pulls them in. Client components receive plain records as props from server components.
- **Access functions** (`listProducts()`, `getProduct(id)`, …) are async, return deep copies (callers
  can never mutate the shared records) and return `null` for unknown IDs.
- **API-shaped records.** JSON-compatible values only (ISO timestamp strings, no `Date` objects or
  classes), so they can cross to client components and match future API responses.
- **Relationships** are stored in one direction (dispatch → customer/products/delivery staff,
  ticket → customer/assignee/related records, escalation → source record/supervisor, assistant
  action → referenced records); reverse lookups are derived. IDs are typed per kind (`PRD-…`, `DSP-…`).
- **Derived, never stored.** Stock status, "delayed", "open", "today" and every dashboard figure are
  computed by pure functions in `lib/domain`. Module pages and `getDashboardSummary()` use the same
  summary functions, so they cannot disagree.
- **Fixed sample clock.** `SAMPLE_NOW` (1 Dec 2026, 11:30 IST) is the "now" for all sample data;
  nothing calls `Date.now()` / `new Date()` during render (a Cache Components requirement and what
  keeps output deterministic). Business days and display times always use `Asia/Kolkata`.
- **Honest simulation.** Assistant actions, stock adjustments and dispatch status changes are typed
  `execution: "simulated"`; the type cannot describe any of them as executed. Every data page shows a
  "Sample data · as of …" badge.
- **Read-only.** Nothing writes to the data layer. Simulated stock adjustments and dispatch status
  changes live in two per-tab, in-memory ledgers in the browser and are applied on top of these
  records (see *Simulation session*). The knowledge base has no ledger at all.
- **Static rendering.** The functions resolve immediately from memory, so every route is still
  prerendered. When a function starts doing real I/O, add `'use cache'` + `cacheLife()` to it (or
  render its consumer inside `<Suspense>`), otherwise the build reports a blocking route.
- **Tests** (`npm test`, Vitest): dataset integrity (IDs, references, roles, timestamps, statuses,
  languages, simulated actions, no contact data), pure rules, access-layer copy/null/JSON behaviour,
  dashboard figures against hand-calculated values, inventory rules (filters, adjustment
  validation, ledger, `withInventory` equivalence), dispatch rules (transition matrix, status-change
  validation, ledger, list filters, `withDispatches` equivalence, seeded random sequences) and
  knowledge rules (reading order, search over every field, filters, excerpts, highlighting, section
  anchors, citations from recorded conversations).
- **Replacing mocks with APIs:** change one `lib/data/<resource>.ts` module at a time to call
  `lib/api/<resource>.ts`. The domain types are camelCase; the existing health client mirrors
  snake_case, so either the backend serialises camelCase (Pydantic `alias_generator`) or the API
  module maps field names.

### Voice assistant workspace (`/assistant`)

A **simulated** voice experience: it replays recorded sample conversations deterministically.
It never requests the microphone, captures or plays audio, calls Gemini, or changes any record.

```
app/(app)/assistant/page.tsx   server: reads sessions + referenced records via lib/data,
        │                      builds display models (lib/voice/replay-view), formats times (IST)
        ▼  plain props
components/voice/              client: VoiceWorkspace → SessionSetup · VoiceStage · Transcript
        │                      useVoiceReplay = useReducer(transition) + one timer per step
        ▼
lib/voice/                     pure: session-machine · replay-script · replay-view · status
```

- **State machine** (`lib/voice/session-machine.ts`). Phases are the domain `VoiceSessionState`
  (idle, connecting, listening, thinking, speaking, ended, error). Every phase change is checked
  against `ALLOWED_TRANSITIONS`; an event that does not apply returns the same state object, so
  invalid transitions cannot happen. **Pause is a flag, not a phase**: a paused session keeps its
  phase and stops advancing, so the domain type is unchanged.
- **Replay** (`lib/voice/replay-script.ts`). Each user message becomes a SPEAK step (listening);
  each assistant message becomes UNDERSTAND, then PROCESS and VERIFY when it carries an action
  (thinking), then RESPOND (speaking): the product's Speak → Understand → Process → Verify →
  Respond pipeline. Step durations are fixed (speaking time scales with text length, capped).
  What the transcript shows for a step is derived by `frameAt()`; nothing is stored twice.
- **Timers.** `useVoiceReplay` keeps exactly one `setTimeout` pending (for the current step),
  cleared on every state change, pause and unmount. Resuming replays the current step from its
  start. There are no animation frames: all motion is CSS.
- **Honesty.** Every action card shows a visible "Simulated" label and a note saying what did not
  happen (no live system queried, nothing submitted, nobody notified).
- **SOP citations.** A knowledge reference on an action card (today only KB-003 in SES-0105) links to
  the SOP's page (`knowledgeHref`). Every other referenced record stays a plain label, and the replay
  content, display model and timing are unchanged (Milestone 9, approved decision D9).
- **Accessibility.** Native radio group (language) and select (conversation); the controls keep
  keyboard focus when they become unavailable (Base UI `focusableWhenDisabled`), and focus moves to
  Restart after End or a simulated error. The transcript is a focusable `role="log"`; each message
  carries its `lang` (mr-IN / hi-IN / en-IN). It follows new entries only while the reader is at the
  bottom. Waveform, orb and spinners stop under `prefers-reduced-motion`, with static,
  state-specific shapes. Pipeline label sizes use container queries on the stage width.
- **Tests.** Pure logic (machine, replay, display model, status) and server-rendered component
  markup (`react-dom/server`, no extra dependency) run in `npm test`.
- **Demo-only control.** "Simulate a connection error" renders only outside production builds
  (`next dev`, tests); Next.js inlines `NODE_ENV`, so production bundles do not contain it.

### Operations dashboard (`/dashboard`)

```
app/(app)/dashboard/page.tsx     server: getDashboardSummary() + listProducts() + listDispatches()
                                 + listCustomers() + workspace + member
        ▼  plain props
components/dashboard/            DashboardLive (client): applies this tab's simulated stock adjustments
                                 with withInventory() and dispatch status changes with
                                 withDispatches(), then renders DashboardView → KpiCard ×6,
                                 AttentionList, DispatchOverview, SupportOverview, InventoryOverview,
                                 AssistantActivity; buildKpis() picks values, tone, copy and link
```

- **Rendering.** `DashboardView` is presentational and stateless. `DashboardLive` is the one client
  boundary: with all ledgers empty it renders the server summary unchanged (the markup is
  byte-identical, tested), so the page still prerenders as static HTML. Each non-empty ledger
  recomputes only its own parts: `withInventory` (products), `withDispatches` (dispatch figures and
  the delayed-dispatch attention group, at the summary's `asOf`), `withTickets` (ticket figures and
  the priority-ticket attention group) and `withEscalations` (escalation figures and the escalation
  attention group). Tests prove every composition order (all 24 for four ledgers) equals
  `summarizeDashboard()` on the adjusted records, including 400 seeded random four-ledger sessions.

- **One source of figures.** Every number comes from `DashboardSummary`, which
  `summarizeDashboard()` derives with the same summary functions the module pages use. The UI does
  no business calculation (bar widths are display proportions only).
- **Needs attention** is ranked in the domain and rendered as-is (the UI never sorts or filters):
  all unresolved escalations, then out-of-stock products, then delayed dispatches, then open
  high-or-urgent tickets; within a group, highest priority first, then oldest / most overdue. Each
  item carries priority, status, customer/record context and (for dispatches) minutes overdue. The
  list size per group equals the matching KPI (tested).
- **Links.** `recordHref(ref)` in `lib/navigation.ts` gives a record's destination: its own page
  where the module has record pages (products → `/inventory/PRD-…`, dispatches → `/dispatches/DSP-…`,
  tickets → `/tickets/TKT-…`, escalations → `/supervisor/ESC-…` since Milestone 8), otherwise the
  module that owns it (`RECORD_ROUTES`). Attention items, reorder alerts, product, dispatch, ticket and
  escalation pages use it.
- **Status colours** use `StatusBadge`: colour marks a dot or icon, text stays foreground, so status
  never relies on colour alone and contrast does not depend on tints.

### Inventory (`/inventory`, `/inventory/[productId]`)

```
app/(app)/layout.tsx              SimulationSessionProvider (client): the tab's simulated-change ledgers
app/(app)/inventory/page.tsx      server: listProducts() → InventoryWorkspace (client)
app/(app)/inventory/[productId]/  server: generateStaticParams (all 24 products) + getProductDetail()
        ▼  plain props                    → ProductStockPanel (client) + LiveProductRelatedRecords (client)
lib/domain/inventory.ts           pure: stock status, alerts, filters, adjustment validation and ledger
```

- **Simulated adjustments.** Stock received (adds), stock issued (subtracts) and manual correction
  (sets the counted quantity). Each is validated, reviewed (before → after stock and status) and only
  then confirmed. A confirmed adjustment is appended to an **append-only ledger** held in React state
  in the `(app)` layout: product, type, entered quantity, previous and resulting quantity, normalised
  reason, confirmation order, `execution: "simulated"`. Nothing reaches the data layer, a server or
  browser storage; reloading, opening a new tab or leaving the app clears it. Reset requires
  confirmation in an alert dialog.
- **One copy of the data.** Pages pass the sample products from the data layer; components derive
  current stock with `applyStockAdjustments(products, ledger)` and every figure with the domain
  functions (`summarizeInventory`, `getInventoryAlerts`, `filterProducts`). No component stores
  product copies or recomputes a rule.
- **Validation** (`validateStockAdjustment`): whole numbers only (comma grouping accepted), at most
  1,00,000 per adjustment; received and issued at least 1; issued at most the current stock (stock
  never goes negative); a correction must differ from current stock; a reason is required, at most
  200 characters after trimming; unknown products are rejected. `recordStockAdjustment` re-validates
  against the stock as adjusted by the whole ledger at the moment of confirming, so two issues can
  never together take out more than was available.
- **Dashboard consistency.** `withInventory(summary, products)` recomputes only the product-derived
  parts of the dashboard summary (inventory figures, reorder alerts, out-of-stock attention items in
  their ranked place). Tests prove it equals `summarizeDashboard()` on the adjusted records across
  fixed scenarios and 300 seeded random ledgers; every other section is reused unchanged.
- **Navigation.** The provider lives in the `(app)` layout, which persists across client-side
  navigation, so inventory, product pages, dispatch pages and the dashboard always show the same
  adjusted stock. Routes kept hidden by `<Activity>` re-render on ledger changes. The ledgers start
  empty, so server HTML and the first client render always match (no hydration mismatch).
- **Product pages.** All 24 are prerendered by `generateStaticParams`. Other IDs render on request
  and call `notFound()`: the not-found UI with `noindex`. Because Cache Components streams the shell
  first, the first request for a new unknown path returns HTTP 200; repeat requests for the same
  path return 404 (observed; documented Next.js behaviour). Related records are derived by
  `describeProductActivity`: active dispatches carrying the product and open tickets about it. Since
  Milestone 6, `LiveProductRelatedRecords` re-derives the active dispatches in the browser from the
  dispatches that carry the product (`getProductDetail().dispatchRecords`) with the tab's status
  changes applied, so a delivered or cancelled dispatch drops off; with no changes it renders the
  server-computed list unchanged (tested). Since Milestone 7 it does the same for open tickets
  (`getProductDetail().ticketRecords`, any status, with the tab's ticket updates applied), so
  resolving a ticket removes it and reopening one adds it back.
- **Accessibility.** Native search input, selects and radio group; the result count is a polite
  status region. The dialog (Base UI) traps focus, starts on the first field, moves focus to each
  step's heading, sends focus to the first invalid field with errors linked by `aria-describedby`,
  and returns focus to the Adjust button that opened it (or the search field if a filter hid it).
  List: a table where its container is at least 42rem wide (Category from 56rem, Last updated from
  64rem), stacked cards below.

### Simulation session (four ledgers)

```
app/(app)/layout.tsx → SimulationSessionProvider   state = { stock: StockAdjustmentLedger,
                                                             dispatch: DispatchChangeLedger,
                                                             ticket: TicketUpdateLedger,
                                                             escalation: EscalationDecisionLedger }
  useStockAdjustments() / useAdjustedProducts()     Milestone 5 API, unchanged (re-exported by
                                                    components/inventory/stock-adjustments.tsx)
  useDispatchChanges() / useAdjustedDispatches()    dispatch status changes
  useTicketUpdates() / useAdjustedTickets()         ticket status changes and assignments
  useEscalationDecisions() / useAdjustedEscalations() supervisor decisions on escalations
  useSimulationSession()                            the four counts + resetAll()
```

- **Independent for writes, append-only.** Each ledger is appended to only through its own domain
  functions (`recordStockAdjustment`, `recordDispatchChange`, `recordTicketStatusChange` /
  `recordTicketAssignment`, `recordEscalationDecision`), which re-validate against the latest ledger
  read synchronously from a ref. No ledger creates or changes an entry in another. Rejected drafts
  leave every ledger untouched.
- **One read dependency (Milestone 8).** Resolving a ticket is blocked while an escalation raised
  from it awaits a decision, so the provider's ticket recorders apply the latest escalation ledger to
  the sample escalations at confirmation (`withEscalationDecisions`). Callers pass sample escalation
  records; the session never validates against stale escalation state. This is safe because
  decisions are final (no reopening) and there is no per-ledger reset: one reset clears all four
  together, so a recorded ticket update can never be invalidated afterwards (seeded random
  interleavings prove no ticket is ever resolved while its escalation awaited a decision).
- **One reset.** `SimulatedChangesNotice` (on inventory, product, dispatch, ticket, supervisor,
  escalation and dashboard pages) counts the four kinds separately ("A, B, C and D") and offers one
  "Reset simulated changes" that clears all four after an alert dialog listing every count.
  Reloading, opening a new tab or leaving the app also clears them; nothing is written to browser
  storage.

### Dispatches (`/dispatches`, `/dispatches/[dispatchId]`)

```
app/(app)/dispatches/page.tsx        server: listDispatches/Customers/Products/TeamMembers + snapshot
        ▼  plain props                       → DispatchWorkspace (client)
app/(app)/dispatches/[dispatchId]/   server: generateStaticParams (all 14) + getDispatchDetail()
        ▼  plain props                       → DispatchDetail (client) + CustomerCard (server) and
                                               DispatchRelatedRecords (client: ticket ledger applied)
lib/domain/dispatches.ts             pure: timing rules, transition matrix, status-change validation,
                                     applyDispatchChanges / recordDispatchChange, history
lib/domain/dispatch-list.ts          pure: list rows (names resolved, placeholders for missing
                                     records), search and filters
```

- **Lifecycle.** Scheduled → Packed → In transit → Delivered, plus Cancelled from Scheduled or
  Packed only. Exactly five of the 25 status pairs are allowed (`DISPATCH_TRANSITIONS`, tested);
  delivered and cancelled are final; nothing moves backwards; repeats are rejected. Each blocked
  action has a reader-facing reason ("Mark it as packed first.", "Delivered dispatches are final…").
- **Rules checked on every change** (`validateDispatchChange`, re-run at confirmation by
  `recordDispatchChange` against the session-adjusted dispatch): the dispatch exists; the transition
  is allowed; Packed → In transit needs an assignee who is a delivery-role team member; cancelling
  needs a non-empty reason after trimming; any note or reason is at most 200 characters; the change
  time is not before the record's own latest timestamp.
- **Time.** Every change is stamped with the sample snapshot time (`getDataSnapshot().asOf`, 1 Dec
  2026, 11:30 IST), never the real clock, so "today", "delayed" and the integrity order of
  timestamps stay consistent. In transit sets `dispatchedAt`, delivered sets `deliveredAt`; every
  change sets `updatedAt`. Seeded random sequences prove every resulting record still satisfies the
  dataset's integrity constraints.
- **Ledger entry.** `{ sequence, dispatchId, previousStatus, newStatus, reason (null or text),
  effectiveAt, execution: "simulated" }`, in confirmation order. Session activity on the dispatch
  page lists one dispatch's entries newest first.
- **Stock is never touched.** Dispatch lines show the product's current, session-adjusted stock and
  stock status for information; nothing blocks on it, and no dispatch change deducts, reserves or
  restores stock.
- **No automatic follow-ups.** Tickets and escalations that refer to a dispatch never change when its
  status changes (for example, cancelling `DSP-1043` leaves `ESC-0031` pending).
- **Dialog.** Choose → review → done (Base UI): available changes as a radio group, unavailable ones
  listed with reasons, an optional note (a required reason when cancelling), a review of the status
  change, sample time, effect on the figures and the stock statement, then a status message. Focus
  starts on the first choice, moves to each step's heading and to the first invalid field, and
  returns to the Update button that opened it; when the change made the dispatch final (no button
  any more), to the dispatch's link on the list or the Status heading on the dispatch page.
- **List.** Sample order. A table where its container is at least 42rem wide (Items from 56rem,
  Delivery staff from 64rem), stacked cards below. Final dispatches have no Update action.
- **Unknown IDs** render the not-found UI with `noindex`, exactly as product pages do.
- **Related tickets** on a dispatch page show their status with the tab's ticket updates applied
  (since Milestone 7); related escalations show the tab's supervisor decisions and link to their own
  page (since Milestone 8). A dispatch status change never changes either.

### Support tickets (`/tickets`, `/tickets/[ticketId]`)

```
app/(app)/tickets/page.tsx           server: listTickets/Customers/Products/TeamMembers/Escalations
        ▼  plain props                       → TicketWorkspace (client)
app/(app)/tickets/[ticketId]/        server: generateStaticParams (all 12) + getTicketDetail()
        ▼  plain props                       → TicketDetail (client) + CustomerCard (server) and
                                               TicketEscalations, TicketOriginPanel (client)
lib/domain/tickets.ts                pure: transition matrix, owner and escalation rules, status and
                                     assignment validation, applyTicketUpdates / record*, history,
                                     owner candidates, queue order and summary
lib/domain/ticket-list.ts            pure: list rows (names resolved, placeholders for missing
                                     records), search and filters
```

- **Lifecycle.** Open → In progress / Waiting on customer / Resolved; In progress ⇄ Waiting on
  customer; either → Resolved; Resolved → In progress (reopen) or Closed. Exactly nine of the 25
  status pairs are allowed (`TICKET_TRANSITIONS`, tested). Closed is final, nothing returns to Open,
  only a resolved ticket can be closed, and repeats are rejected, each with a reader-facing reason.
- **Two independent event types** on one ticket ledger, sharing one sequence:
  `{ kind: "status", previousStatus, newStatus }` and
  `{ kind: "assignment", previousAssigneeId, newAssigneeId }`, each with `ticketId`, `note`,
  `effectiveAt` (the sample time) and `execution: "simulated"`. A status change only sets status,
  `updatedAt` and `resolvedAt` (stamped when resolved, cleared on reopen, kept on close); an
  assignment only sets the owner and `updatedAt`. Each is validated on its own; a rejected one
  appends nothing and changes nothing.
- **Owner rule.** In progress, waiting on customer and resolved need an owner who can handle tickets
  (support, owner or operations manager). Assignment is allowed only on unresolved tickets, only to
  a different eligible member, and never to nobody (no unassignment). The owner dialog lists every
  eligible member with their current unresolved workload and whether they speak the customer's
  language; it recommends no one.
- **Escalation rule.** Resolving is blocked while an escalation raised from the ticket is awaiting a
  supervisor decision (pending or acknowledged), checked against the escalation as decided in this
  tab (sample status plus the tab's decisions, applied again at confirmation); the message names each
  escalation and its status and links to each escalation's page. Other changes stay available. No
  ticket function changes an escalation, and no decision changes a ticket.
- **Notes.** A resolution note and a reopening reason are required (non-empty after trimming); any
  other note is optional; every note is at most 200 characters.
- **Queue order** (`orderTicketQueue`): unresolved first, urgent → high → medium → low, oldest first
  within a priority; then resolved and closed, most recently updated first; ticket ID breaks ties.
  The list groups the two parts and shows sample values next to anything changed in the tab.
- **Consistency.** The ticket list, ticket pages, dashboard (`withTickets`), product pages
  (`LiveProductRelatedRecords`) and dispatch pages (`DispatchRelatedRecords`) all apply the same
  ticket ledger with `applyTicketUpdates`. Ticket pages show related dispatches and products with
  the dispatch and stock ledgers applied; ticket updates never change either.
- **Dialog.** One Base UI dialog per page handles both kinds (choose → review → done). Focus starts
  on the first choice, moves to each step's heading and to the first invalid field, and returns to
  the button that opened it; if that action is no longer possible, the ticket's other action, then
  its link on the list, or the Status heading on the ticket page.
- **Unknown IDs** render the not-found UI with `noindex`, as product and dispatch pages do.

### Supervisor and escalations (`/supervisor`, `/supervisor/[escalationId]`)

```
app/(app)/supervisor/page.tsx        server: listEscalations/Tickets/Dispatches/Sessions/Customers/
        ▼  plain props                       TeamMembers + getCurrentMember → EscalationWorkspace (client)
app/(app)/supervisor/[escalationId]/ server: generateStaticParams (all 5) + getEscalationDetail()
        ▼  plain props                       → EscalationDetail, EscalationSource (client) + CustomerCard
lib/domain/supervisor.ts             pure: transition matrix, who may decide, decision validation,
                                     applyEscalationDecisions / recordEscalationDecision, history,
                                     queue order and summary
lib/domain/escalation-list.ts        pure: list rows (source, customer, supervisor and raiser resolved,
                                     placeholders for missing records), search and filters
lib/data/supervisor.ts               getEscalationDetail: the source ticket / dispatch / conversation
                                     (ticket and dispatch mocks read directly, avoiding an import cycle)
```

- **Lifecycle.** Pending → Acknowledged, Resolved or Dismissed; Acknowledged → Resolved or
  Dismissed. Resolved and dismissed are final; nothing returns to pending. Exactly five of the 16
  status pairs are allowed (`ESCALATION_TRANSITIONS`, tested); each of the 11 blocked pairs (4
  repeats, 6 from a final status, 1 back to pending) has a reader-facing reason.
- **Who decides.** The acting member is the signed-in sample member (`getCurrentMember()`, TM-01,
  the owner). Only members who can supervise decide. The assigned supervisor decides in their own
  name; the owner may decide anyone's escalation and is recorded as acting **on behalf of** the
  assigned supervisor; an operations manager decides only escalations assigned to them. There is no
  role switching. Members who may not decide see no Decide action and are told why.
- **Notes and time.** Acknowledging takes an optional note; resolving needs a resolution note;
  dismissing needs a reason. Notes are trimmed with whitespace collapsed, at most 200 characters.
  Every decision is stamped with the sample time and cannot be earlier than any time on the record.
  Acknowledging sets `updatedAt`; resolving or dismissing also sets `closedAt` and `resolutionNote`.
  Source, reason, priority, supervisor, raiser and creation time never change.
- **Ledger entry.** `{ sequence, escalationId, previousStatus, newStatus, decidedBy, onBehalfOf
  (null or the assigned supervisor), note (null or text), effectiveAt, execution: "simulated" }`.
  `applyEscalationDecisions` throws on an entry the rules could never produce (including an
  inconsistent decider / on-behalf pair). Session activity on the escalation page lists entries newest
  first with who decided.
- **No automatic follow-ups.** A decision never changes a ticket, dispatch, stock or conversation.
  Resolving or dismissing a ticket's escalation only makes the ticket resolvable by its owner; the
  review step and escalation page say so.
- **Queue order** (`orderEscalationQueue`): awaiting a decision first, by priority then age (the
  dashboard's order); then decided ones, most recently closed first; escalation ID breaks ties.
  Filters: status (including "awaiting a decision" and "decided"), priority, source kind, assigned
  supervisor. Search: ID, reason, source ID, customer and resolution note.
- **Consistency.** The queue, escalation pages, ticket pages and list (badges, escalated count,
  resolve blocking, `TicketEscalations`), dispatch pages (`DispatchRelatedRecords`) and the dashboard
  (`withEscalations`: the pending-escalations KPI, support panel and escalation attention group) all
  apply the same decision ledger with `applyEscalationDecisions`.
- **Dialog.** Choose → review → done (Base UI), sharing `NoteField` and `useFlowFocus` from
  `shared/dialog-form` with the ticket dialog. The choose step states who is deciding and on whose
  behalf; the review step shows the status change, decider, sample time, note, effect on the figures
  and what it means for the source record. Focus starts on the first choice, moves to each step's
  heading and to the first invalid field, and returns to the Decide button that opened it; once the
  escalation is decided, to its link on the queue or the Status heading on the escalation page.
- **Known limitation.** The assistant replay (`lib/voice/replay-view.ts`) labels the escalation
  action from the recorded sample ("Urgent priority · pending") and does not follow the tab's
  decisions. This is deliberate (approved decision D7) and keeps Milestone 3 code unchanged.
- **Out of scope.** Creating, reassigning, reprioritising or reopening escalations; notifications;
  reviewing assistant conversations or approval queues; persistence or any backend.
- **Unknown IDs** render the not-found UI with `noindex`, as other record pages do.

### Knowledge base (`/knowledge`, `/knowledge/[articleId]`)

A **read-only** library of the sample business's standard operating procedures (SOPs). There is no
editing, drafting, approval, upload or ingestion, and no session ledger: nothing in the browser
changes an SOP, so knowledge pages show no simulated-changes notice.

```
app/(app)/knowledge/page.tsx         server: listArticles/TeamMembers/Sessions → citedConversationCounts
        ▼  plain props                       → KnowledgeWorkspace (client: search and filters only)
app/(app)/knowledge/[articleId]/     server: generateStaticParams (all 8) + getArticleDetail()
        ▼  plain props                       → ArticleBody, ArticleFacts, ArticleCitations,
                                             SameCategoryArticles (all server-rendered)
lib/domain/knowledge.ts              pure: category labels, isArticleId, section anchors,
                                     citations found in recorded conversations, article languages
lib/domain/knowledge-list.ts         pure: list rows (owner names, placeholder for a missing member),
                                     reading order, search with section excerpts, filters, grouping,
                                     highlighting
lib/data/knowledge.ts                getArticleDetail: the article, its owner, the recorded messages that
                                     cite it and the other SOPs in its category
```

- **Order.** Grouped by category in domain order (dispatch, returns, inventory, billing, customer
  service, safety), then title (case-insensitive), then ID. Plain code-point comparison, so the order
  never depends on locale data. No ranking: search keeps this order.
- **Search.** Case-insensitive; the query splits on any whitespace and **every** term must appear
  somewhere in the SOP (terms may match different fields): ID, title, summary, category (value and
  label), tags, section headings, section points and owner name. Results say where they matched
  ("Matches in title, tags and sections") and show each matching section with up to two matching
  points (the rest counted), marked with `<mark>`, linking to that section.
- **Filters.** Category and owner only. There is no language filter (every SOP is English) and no
  tag or status filter.
- **English only.** Every sample SOP is `en-IN`. The search field says so, and a query in another
  script (for example Devanagari) gets an empty state that explains why it finds nothing. The
  language list is derived from the records (`articleLanguages`), not hard-coded.
- **Review status is not tracked.** The records hold `updatedAt` only: no review date, version,
  effective date or approval. The list and every SOP page say "Review status not tracked" instead of
  working out a status from an invented threshold (approved decision D3). Adding real review data
  would be a data-model change for a later milestone.
- **Section anchors.** `sectionAnchors()` turns each heading into a slug, unique within the SOP
  (`/knowledge/KB-003#exceptions`). Headings carry the anchors, a "Sections" list links to them, and
  list excerpts link straight to them. The global `scroll-padding-top` keeps an anchored heading
  clear of the sticky topbar. Anchors depend only on the SOP's own headings, so they stay stable,
  which also makes them usable as citation targets for a future retriever.
- **Source and citations.** Each SOP page names its owner (and role), last update, language and tags
  and is marked "Sample SOP". "Cited by the assistant" lists the recorded sample messages whose
  simulated action refers to the SOP (`findArticleCitations`, today only SES-0105 → KB-003), with the
  recorded answer in its language and its English translation, and links to `/assistant`. The panel
  says these are replays and that nothing is retrieved live. There is no deep link to one
  conversation, so the panel says which language and recording to choose.
- **More in this category.** The other SOPs that share the category, derived from the category alone
  (not curated cross-references).
- **Known inconsistency in the sample SOPs (left as is, decision D8).** KB-003 says returns outside the
  7-day window need **supervisor** approval; KB-006 sends policy exceptions to the **owner**. ESC-0033
  (a late return on TKT-2047) asks the owner, and the recorded SES-0105 answer, quoting KB-003, says
  "supervisor". The SOP text and the recording are kept unchanged and nothing resolves the ambiguity
  automatically; there are no "see also" links. Resolving it is a content decision for the business.
- **Unknown IDs** render the not-found UI with `noindex`, as other record pages do. On the macOS
  development machine, a **case variant** of a real ID (`/knowledge/kb-003`) can be answered once
  with the canonical page from Next.js's file-system cache (marked `x-nextjs-cache: STALE`) after that
  page has been served, because the filesystem is case-insensitive; the revalidation then runs the
  page code, which rejects the ID, and later requests are 404. Every record route behaves the same
  way; this was not verified on a case-sensitive filesystem.
- **Simulated now, later separately.** Today: recorded conversations cite SOP IDs and the SOP pages
  show those citations. Later, in its own approved phase: embeddings and Vector Search over SOP
  sections, document ingestion, and live cited answers from Gemini. No AI, retrieval, Firestore or
  backend code exists for the knowledge base.
- **Out of scope.** Editing, drafts, approvals, uploads, versions and review workflows; SOP
  translations; links to SOPs from tickets, dispatches, escalations or the dashboard; any interaction
  with supervisor decisions.

### Route preservation (Next.js 16 `<Activity>`)

With Cache Components, Next.js keeps up to 3 visited routes mounted but hidden (`display: none`)
instead of unmounting them (see `02-guides/preserving-ui-state.md`). Effects clean up while a
route is hidden: leaving `/assistant` mid-replay stops its timer and returning resumes from the same
step (verified). End-to-end tests must use visibility-aware queries (`getByRole`, or
`.filter({ visible: true })`), because hidden routes stay in the DOM.

### App shell and design system

- **Route groups.** `(marketing)` and `(app)` share the single root layout, so moving between the
  landing page and the app is a client-side transition. Public URLs carry no group names.
- **Responsive navigation** (pure CSS breakpoints, no layout shift):
  ≥ 1024px full navy sidebar · 768–1023px icon rail with short labels · < 768px compact topbar,
  bottom tab bar (Dashboard, Inventory, Assistant, Dispatches, Tickets) and a full-menu drawer
  (Base UI Dialog: focus trap, Escape, scroll lock, focus return).
- **Adding a module page:** add an entry to `appRoutes` in `lib/navigation.ts`, place it in a
  navigation group, then create `app/(app)/<name>/page.tsx` using `PageContainer` + `PageHeader`
  with `title`/`description` from the registry (and export the same values as `metadata`).
- **Tokens.** Semantic CSS variables in `:root` (shadcn names, so primitives adopt the brand), plus
  `ai` (violet, AI-related UI only), `success` / `warning` / `info`, sidebar navy tokens, and layout
  sizes (`w-sidebar`, `w-rail`, `h-topbar`, `h-tabbar`, `max-w-page`). There is one theme; `.dark`
  is a *scoped surface* (used by the assistant stage), not a theme switch.
- **Active navigation** uses `usePathname()` in small client components (`SidebarNav`, `AppTopbar`,
  `MobileTabBar`, `MobileNav`). Every route is static or (`/inventory/[productId]`) fully covered by
  `generateStaticParams`, so this prerenders without a `<Suspense>` boundary. A dynamic route
  without `generateStaticParams` will need one around these components (see the `usePathname` docs).

### Component conventions

- `components/ui/` holds generated shadcn primitives. Prefer composing or wrapping them over
  editing them, so `npx shadcn add` updates stay easy.
- Feature UI goes in `components/<feature>/` (for example `components/voice/` for the voice
  workspace). Shared app chrome stays in `components/layout/`.
- Server Components by default. Add `"use client"` only to leaf components that need state,
  effects, or browser APIs (microphone, WebSocket).
- Backend calls go through `lib/api/`. Add one module per backend resource with types that mirror
  the backend schemas, as `lib/api/health.ts` does.
- Pages and components read operational data only through `lib/data/` (see *Data layer*), never
  from `lib/mock/` directly.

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
| Embeddings + Vector Search RAG | Backend service for ingestion + retrieval; GCS for source documents; SOP section anchors (`sectionAnchors`) as citation targets |
| Firestore                      | Backend client module + repositories, injected via `api/deps.py`    |
| Auth                           | To be decided (e.g. Firebase Auth / Identity Platform); enforce on HTTP and WS |
