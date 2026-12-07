# Final hackathon readiness

Status of the deployed VaaniDesk demo, the judge demo script, and what to do if something fails.
Verified on **2026-12-07, 11:30–12:00 IST**. Supersedes the feature table in
[demo-readiness.md](demo-readiness.md) where they disagree (that file was last updated 2026-12-06).

> **Update 2026-12-07 (after submission):** the passcode could not be shared with judges, so the
> backend now runs with `DEMO_OPEN_ACCESS=true`: no passcode screen, anyone on the Vercel site gets
> in. The Origin check and the Gemini session caps (10/hour, 30/day, 3 minutes, one at a time)
> still apply. To restore the passcode: `gcloud run services update vaanidesk-api --region
> us-central1 --project gen-lang-client-0036197297 --update-env-vars DEMO_OPEN_ACCESS=false`.
> The passcode notes below describe the gate as it was before this change.

The demo passcode is **not** in this file or anywhere in the repository. Read it with:

```bash
gcloud secrets versions access latest --secret vaanidesk-demo-passcode --project gen-lang-client-0036197297
```

---

## 1. Recommendation

**Ready for judging.** No code change or redeploy is needed. Four things to do before judging:

1. **Run one real Gemini rehearsal on production** from the demo laptop, on the network you will
   present from (about ₹3–11; uses 1 of the 10 hourly / 30 daily sessions). No Gemini session has
   run on the current revision yet (see section 7). In the rehearsal, ask about stock only, or reorder a
   product you will **not** use on stage (see the duplicate rule in section 6).
2. **Present from a phone hotspot, not the venue Wi-Fi.** Ten wrong passcodes from one public IP
   in 10 minutes lock that IP out for 10 minutes, even with the right passcode, and everyone on venue
   Wi-Fi shares one IP.
3. **Open the site 2 minutes before you start**, so the backend wakes from scale-to-zero (about 5 s).
4. **Do not start test Gemini sessions in the last hour**, beyond the one rehearsal. Every session
   counts against the shared caps.

---

## 2. Production

| Part | Value |
| --- | --- |
| Website | https://vaanidesk-gamma.vercel.app (Vercel project `vaanidesk`, deployment `dpl_5DQGCipeHvJp3RuT3zx7WWtmo6Sj`, built 2026-12-07 00:39 IST) |
| Backend | https://vaanidesk-api-a725jtsckq-uc.a.run.app (Cloud Run `vaanidesk-api`, `us-central1`, project `gen-lang-client-0036197297`) |
| Revision | `vaanidesk-api-00006-pj5`, 100% of traffic, created 2026-12-07 11:20 IST |
| Settings | `ENVIRONMENT=production`, `LIVE_VOICE_MODE=gemini`, 180 s sessions, at most 10 sessions/hour and 30/day, min 0 / max 1 instance, 1 vCPU / 512 MiB, request timeout 300 s |
| Data | `gs://gen-lang-client-0036197297-vaanidesk-demo-data/store.json`. **Empty at verification time**: no saved records, no Gemini sessions counted |
| Passcode | Secret Manager `vaanidesk-demo-passcode` (latest version), read by Cloud Run at start-up |

**Deployed equals working tree.** No file in the repository changed after the source for revision
`00006` was uploaded (05:49:44 UTC) or after the Vercel deployment was built (00:39 IST).

---

## 3. What was verified on 2026-12-07

### Quality gate (local, `./scripts/check.sh`)

| Check | Result |
| --- | --- |
| Backend ruff, ruff format, mypy | Pass |
| Backend pytest | **573 passed** |
| Frontend eslint, typecheck | Pass |
| Frontend vitest | **959 passed, 8 skipped** (38 files, 1 skipped) |
| Frontend production build | Pass |

### Production, read-only API checks (38/38 passed)

Nothing was written. These checks used GET requests, the read-only document search, CORS preflights,
and live-socket handshakes that are refused before Gemini opens.

- `/health` 200 (4.8 s on the first call, including a cold start). `/api/v1/health` reports `production`.
- `/docs`, `/openapi.json` and `/redoc` return 404.
- All 9 site pages return 200, and the inventory page renders the sample products.
- `/api/v1/access`: without a passcode it returns "required, not granted"; with the real passcode, "granted"; with one wrong passcode, "not granted".
- Every data route returns **401** without the passcode. With the passcode but a foreign `Origin`, it returns **403**.
- CORS allows only `https://vaanidesk-gamma.vercel.app`.
- With the passcode, the demo records, documents, dispatches, dispatch changes, tickets and webhook status all read 200.
- Document search answers "What is the return window for damaged goods?" with KB-003 *Returns and replacement policy* › *Standard returns*: "Damaged or incorrect goods can be returned within 7 days of delivery with the invoice." It answers "What is the maternity leave policy?" with `not_found`.
- Live socket: with no passcode, refused (403); with the passcode but a foreign Origin, refused (403); with the passcode but no billing acceptance, accepted with subprotocol `vaanidesk`, then `billing_not_accepted` and close 4402. No Gemini call is made and no session cap is used.

### Production, real browser (Chrome for Testing, as a judge)

Landing page → **Open VaaniDesk** → passcode screen (password field) → a wrong passcode shows
"That passcode is not right…" → the real passcode opens `/dashboard`. The browser remembers it, so
there is no re-prompt on navigation. Then:
- **Inventory:** searching "exhaust" shows Exhaust fan 150 mm, 12 pcs, Low stock.
- **Knowledge › Ask a question:** cited answer, and "documents don't cover this… Searched 8 documents" for the uncovered question.
- **Dispatches:** loads with no error.
- **Assistant:** **Start talking** opens the socket *without* billing acceptance and shows **Start Gemini session**, which arms after about 1.5 s. It was not clicked.

There were no console errors and no unexpected API errors. Two assertions in my script were wrong
(the list does not show SKUs, and the billing copy reads "Press Start Gemini session to begin."); the
screenshots confirm the page is correct.

### Local, real browser (no Gemini, throwaway store, no Google project configured)

Typed stand-in (`LIVE_VOICE_MODE=offline`) through the real `/assistant/live` page:

| Flow | Result |
| --- | --- |
| Session opens as "Demo mode", no billing step, no `accept_billing` | Pass |
| "How many exhaust fans do we have?" | Exhaust fan 150 mm (FN-EXH-150): 12 pieces, low; reorder level 25 |
| Field update: "received 20 coils of 2.5 copper wire, supplier delivery" | Read-back card; nothing saved until **Confirm**; then ADJ-0001 saved |
| Workflow: "reorder 100 pieces of exhaust fan" | Read-back with product, quantity and stock |
| "yes, but make it 50" | **Not executed** |
| "haan, kar do" | Exactly one WF-0001 `reorder_request`, `simulated` |
| Same reorder again | Refused: "already on record" |
| "What is the return window for damaged goods?" | SOP answer citing KB-003 |
| **End** | Session closed; "Start new conversation" offered |
| Dispatch DSP-1047 › Update status › Delivered › Review change › Confirm and save | Nothing saved at the review step; DSC-0001 saved after confirming; still Delivered after a reload |
| Gemini session caps | `live_session_starts` stayed 0 (the stand-in is never counted) |

Audio path (`frontend/scripts/live-audio-browser-check.mjs`, fake microphone, fake-audio backend):
- **82/89 as shipped.** The 7 failures are stale expectations in the test script: removed banner and
  mic-status markers, changed copy, and the sidebar link that moved from `/assistant` to
  `/assistant/live`.
- **85/91 with that link corrected**, and the "leaving the page" checks then pass: navigating away
  mid-session stops the microphone, closes the WebSocket and closes every AudioContext.
- Also passed: mic permission granted and denied (denial explained, typing still works),
  push-to-talk by mouse, Space and tap, barge-in, autoplay-blocked sound, no microphone device, and
  **End** releasing the microphone.

Backend unreachable (frontend pointed at a non-local address with nothing listening):
- The passcode screen does not trap the user; the app opens.
- Inventory and dispatch pages still render (sample data).
- Knowledge shows "Could not reach the VaaniDesk backend. Try again in a moment."
- The assistant shows "Couldn't connect. Try again. … The VaaniDesk backend could not be reached. Wait a few seconds…"
- No uncaught errors. The dashboard's Recent-activity outage note was not confirmed (it is below the fold).

### Earlier evidence (Cloud Run logs, read-only)

- **One real Gemini session on the deployed backend:** revision `00003`, 10:46 IST, `LIVE-CF4F6B41`.
  Gemini opened `gemini-3.8-live` in `us-central1`, **called `check_product_stock` itself** (found), and the turn sent 5.3 s
  of audio and got a 3.9 s spoken reply. About 7,000–7,800 tokens per turn.
- The hourly cap refused a session (revision `00004`, cap set to 1 for that test).
- The wrong-passcode lockout fired (revision `00005`).
- The team reports 4 real Gemini voice tests in total; the other 3 are not in the deployed logs
  (presumably local runs) and were not re-checked.

---

## 4. Features: real, demo-only, not built

| Feature | Status |
| --- | --- |
| Passcode gate, CORS + Origin checks, lockout, API docs off | **Working in production** (verified above) |
| Inventory page (search, filters, product pages) | **Working**, on **sample data** for the fictional "Sharma Traders, Pune". Stock adjustments made on this page are **simulated in the browser tab only** |
| Document Q&A (`/knowledge` › *Ask a question*) | **Working in production**. Keyword (BM25) search over 8 sample SOPs plus uploaded `.md`/`.txt`; quotes passages verbatim with document and section. **Not** Gemini, not a vector database |
| Dispatch status changes, new dispatches, new tickets | **Working in production**, saved in the demo store (survives reload). No courier, customer or warehouse is contacted |
| Escalation decisions, ticket status changes on their pages | Simulated in the browser tab |
| Live assistant, Gemini mode | Real Gemini Live on Vertex AI: push-to-talk or typing, 13 backend tools (stock lookup, stock update, reorder / out-of-stock workflow, document search, handoff, find/update dispatches, find/raise tickets, find/decide escalations, confirm/cancel). The backend runs every tool; every write is read back and needs a clear yes or **Confirm** |
| Reorders, out-of-stock reports | Saved as `simulated` records. No supplier or purchasing system is contacted |
| Handoff to a person | Saved; nobody is contacted (no webhook configured in production) |
| Reply language (English / हिन्दी / मराठी) | Built. Only an **English** session is evidenced with real Gemini on the deployed backend |
| `/assistant` *Sample conversations* | **Recorded examples**, not live. Do not present them as live Gemini |
| Vertex AI Search, embeddings, Firestore, CRM/ERP, PWA offline mode | Not built |

---

## 5. The 5-minute judge demo

### Before you start (T-15 to T-2 min)

1. Laptop on a **phone hotspot**. Chrome. Headset with a microphone (push-to-talk avoids echo).
2. Open https://vaanidesk-gamma.vercel.app/dashboard and enter the passcode once (paste it, don't
   type it). Wait for the dashboard. "Connecting to VaaniDesk…" for up to about 5 s is the cold start.
3. Open tabs in this order:
   1. `/`
   2. `/dashboard`
   3. `/inventory`
   4. `/knowledge`
   5. `/dispatches/DSP-1047`
   6. `/assistant/live`
4. **Check shared state.** Production data is shared by everyone with the passcode.
   - Tab 5: DSP-1047 must still say **In transit**. If not, use DSP-1048 or DSP-1049 (both in transit).
   - Tab 2, scroll to **Recent activity**: there must be no reorder for *Exhaust fan 150 mm*. If there
     is one, reorder **LED batten 20 W** on stage instead (120 pcs, low).
5. The microphone must already be allowed for the site (allow it during the rehearsal).
6. Have the fallbacks ready (section 5.2): `VaaniDesk-Demo-v2.mp4` paused at the voice segment, and
   optionally the local typed stand-in.

### Step 1 · The problem (0:00–0:30) · tab 1

- **Do:** show the landing page.
- **Say:** "Small distributors and field teams across India run operations on phone calls, WhatsApp
  messages and paper registers. A warehouse hand or a delivery rider can't stop to fill in English
  forms. Updates arrive late, information is scattered, and mistakes like a double order cost real
  money."
- **Expect:** the landing page.

### Step 2 · One workspace (0:30–1:00) · tab 2

- **Do:** point to *How can I help you today?*, **Start talking**, the quick actions, and the
  sidebar: Assistant, Inventory, Dispatches, Support Tickets, Escalations.
- **Say:** "VaaniDesk puts it in one place. This is sample data for a fictional electrical
  distributor in Pune, Sharma Traders. Inventory, deliveries, tickets, escalations and the
  company's own policies, plus one assistant you can talk to, across all of them. Nothing changes
  until you confirm."
- **Expect:** the dashboard; badge "Sharma Traders, Pune · Demo mode".
- **If it fails:** if it stays on "Connecting to VaaniDesk…" for more than 10 s, go on to Step 3
  (that page needs no backend) and reload tab 2 later.

### Step 3 · Inventory lookup (1:00–1:30) · tab 3

- **Do:** type `exhaust` in *Search products by name, SKU, or category…*.
- **Expect:** Exhaust fan 150 mm · 12 pcs · Low stock.
- **Say:** "A rider asks: do we have exhaust fans? Twelve, below the reorder level of twenty-five,
  so it's flagged low. We'll act on that by voice in a minute."
- **If it fails:** this page is served by Vercel and works even if the backend is down. Reload.

### Step 4 · Answer from company documents (1:30–2:15) · tab 4

- **Do:** under **Ask a question**, type `What is the return window for damaged goods?` and press
  **Ask**. Then ask `What is the maternity leave policy?`
- **Expect:**
  - First question: "Sample SOP · KB-003 Returns and replacement policy · Section: Standard
    returns", quoting "Damaged or incorrect goods can be returned within 7 days of delivery with the
    invoice."
  - Second question: "The company documents don't cover this, so there is no answer to show.
    Searched 8 documents."
- **Say:** "Answers come from the company's own SOPs, quoted word for word with the document and
  section. When the documents don't cover something, VaaniDesk says so instead of making it up.
  The voice assistant uses this same search as one of its tools."
- **Honesty:** this panel is keyword search, not Gemini. Don't call it RAG or vector search.
- **If it fails:** on "Could not reach the VaaniDesk backend", press **Check again** once; otherwise
  open `/knowledge/KB-003#standard-returns` and read the section.

### Step 5 · Field update (2:15–2:50) · tab 5

- **Do:** **Update status** → choose **Delivered** → **Review change** → point at the review →
  **Confirm and save** → reload the page.
- **Expect:** "This change is saved in the VaaniDesk demo store and stays after a reload." The status
  history shows the change, and the dispatch is still Delivered after the reload.
- **Say:** "Amit, our rider, has just delivered DSP-1047 to Sai Hardware Mart. One update, a review
  of exactly what will change, an explicit confirm, and it's saved. It survives a reload. No courier
  or customer is contacted; this is a demo store."
- **If it fails:** if it is already Delivered, use DSP-1048 or DSP-1049. On "Not saved…", press
  **Try again** once, then move on.

### Steps 6 + 7 · Workflow with explicit confirmation, by real Gemini voice (2:50–4:15) · tab 6

These steps run in **one** Gemini session. The reorder workflow is driven by Gemini's function
calling, and each session is capped at 3 minutes and counts against the hourly cap, so splitting
them would double both the cost and the connection risk.

1. **Do:** pick **English**. Press **Start talking**, wait for the orange **Start Gemini session**
   to become active (about 1.5 s), and click it **once**. Allow the microphone if asked.
   - **Expect:** the badge changes to **Gemini Live**.
   - **Say:** "This is now a live, billed Gemini session on Vertex AI."
2. **Do:** tap the mic and say *"How many ceiling fans do we have?"*, then tap to send.
   - **Expect:** your words in the transcript, a stock card (Ceiling fan 1200 mm, 84 pieces, in
     stock), and a spoken reply.
   - **Say:** "Gemini doesn't guess. It called our backend's stock tool and is reading the real
     number back."
3. **Do:** tap and say *"Raise a reorder request for one hundred exhaust fans."*
   - **Expect:** a confirmation card: "Raise a reorder request for 100 pieces of Exhaust fan 150 mm
     (FN-EXH-150). Current stock is 12 pieces (low stock), reorder level 25 pieces." Gemini asks you
     to confirm.
   - **Say:** "This is the workflow. Gemini can only propose. The backend reads back the exact
     product, quantity and stock, and waits."
4. *Optional, if time:* say *"Yes, but make it fifty."*
   - **Expect:** nothing is saved, and Gemini asks again.
   - **Say:** "That isn't a clear yes, so nothing happens."
5. **Do:** say *"Yes, please go ahead."*, or press **Confirm** on the card.
   - **Expect:** the card reads "Confirmed and saved", a WF record appears under **Saved in this
     demo**, and the reply says no supplier was contacted.
   - Use *"Haan, kar do"* only if you rehearsed it with real Gemini; it is verified with the typed
     stand-in only.
6. **Do:** press **End**.

**If voice fails:**

| You see | Do |
| --- | --- |
| *Voice session limit reached*, *Another session is active* (wait up to 3 min), *Assistant unavailable*, or *Couldn't connect* | Say "the live connection isn't available right now; here is a recording made earlier," and play the voice segment of `VaaniDesk-Demo-v2.mp4`. Or switch to the local typed stand-in (section 5.2) and say clearly that it is **Demo mode, not Gemini**. |
| Session open but the microphone is not heard | Type the same sentences in *Type a message…*. Typed messages still go to Gemini. |
| Gemini answers without a stock card | Ask once more, slowly: "Check stock of ceiling fan." Don't retry more than once. |
| "Reorder request … is already on record" | Say "VaaniDesk refuses duplicate orders, and someone already raised this one." Then reorder *twenty LED battens*. |

### Step 8 · Impact and what's different (4:15–5:00)

- **Do:** stay on tab 6 (the *Saved in this demo* panel), or go back to tab 2.
- **Say:** "What makes this different from a chatbot:
  - It works on your operational data through tools, not on what a model remembers.
  - Every change is proposed, read back and confirmed. The model never executes anything itself,
    and duplicate orders are refused.
  - It's voice-first, push-to-talk, and built for English, Hindi and Marathi.
  - It cites the policy it used or says it doesn't know, and every record says what was and wasn't
    contacted.

  For a distributor, that means stock, deliveries and reorders recorded the moment they happen, by
  the person on the floor, without a form or a phone call to the office."
- **Avoid:** "ordered from the supplier", "the supervisor was notified", "works in noisy
  environments", "supports all Indian languages", "vector search / RAG", or any latency figure.
  None of these is true or measured.

### 5.1 60-second fallback (no Gemini needed; everything here was verified today)

| Time | Do | Say |
| --- | --- | --- |
| 0:00 | Tab 2, Home | "VaaniDesk: one voice-first workspace for stock, deliveries and company knowledge." |
| 0:10 | Tab 3: search `exhaust` | "Twelve exhaust fans, flagged low." |
| 0:20 | Tab 4: ask the return-window question | "Answered from the company's SOP, quoted and cited." |
| 0:35 | Tab 5 (or DSP-1048): Update status → Delivered → Review change → Confirm and save | "A field update, reviewed and confirmed, saved." |
| 0:50 | Tab 6: Start talking (stop at **Start Gemini session**) | "Voice runs on Gemini Live with function calling; every write needs a read-back and a yes. Here is the recording." |

### 5.2 Fallbacks if production is unreachable

- **Recording:** `VaaniDesk-Demo-v2.mp4` (repository root). Call it "a recording made earlier".
- **Local typed stand-in (free, no Gemini).** Run on the laptop:

  ```bash
  cd vaanidesk/backend
  LIVE_VOICE_ENABLED=true LIVE_VOICE_MODE=offline DEMO_STORE_PATH=.demo-data/stage-fallback.json \
    .venv/bin/uvicorn app.main:app --host 127.0.0.1 --port 8000
  # second terminal
  cd vaanidesk/frontend && npm run dev
  ```

  Open http://localhost:3000/assistant/live, press **Start talking**, and type the Step 6/7 lines. The
  badge says **Demo mode**; tell the judges it is the offline stand-in, not Gemini.

---

## 6. Known limitations to keep in mind on stage

- **Shared production data.** Everyone with the passcode uses the same store:
  - A confirmed reorder blocks any later reorder of that product, permanently.
  - Dispatch status changes and stock updates are visible to everyone.
  - Reset (needs approval; it deletes all saved records and the session-cap history, and takes
    effect within about a minute):
    `gcloud storage rm gs://gen-lang-client-0036197297-vaanidesk-demo-data/store.json`
- **Shared Gemini limits.** One session at a time (others see *Another session is active* for up to
  3 min). 10 sessions per rolling hour and 30 per 24 h across all users.
- **Wrong-passcode lockout is per public IP** and refuses even the right passcode while it lasts
  (10 minutes). The in-memory counter resets only when a new revision starts.
- **The Inventory page does not show stock updates confirmed through the assistant.** It shows sample
  data plus this tab's simulated adjustments; the assistant's lookups do include saved updates. Don't
  record a stock update by voice and then point at the Inventory page.
- **First visit while the backend is down** opens the app without asking for the passcode. Once the
  backend is back, reload the page to get the passcode screen.
- **Cold start:** about 5 s for the first request after the backend has been idle.
- The assistant's spoken and written confirmations say "local demo store". In production the store
  is a private Cloud Storage bucket.
- The browser remembers the passcode in `localStorage`. In private windows with storage blocked, it
  is asked again after a reload.

---

## 7. Remaining risks and unverified items

| Item | Status | Mitigation |
| --- | --- | --- |
| A real Gemini session on revision `00006` | **Unverified.** Only billing-gate refusals have run on it. Gemini code is unchanged since revision `00003` (which did run Gemini with a tool call); `usage_limits.py` changed afterwards (unit tests pass) | One rehearsal session (section 1) |
| Real Gemini voice reorder + confirmation; Hindi/Marathi replies; barge-in | **Unverified with Gemini on the deployed backend** (offline/fake-audio only) | Use English and the **Confirm** button on stage |
| Real microphones in Safari, Firefox, Edge and phones | Untested | Present in Chrome on the laptop |
| Venue network blocking WebSockets | Unknown | Phone hotspot |
| Concurrent judges using voice | Possible *busy* or *limit reached* | Fallbacks in Step 6/7 |
| Budget alert (₹1,000/month) | It **emails only; it does not stop spending**. Worst case at the caps is about ₹600/day | Emergency stop (section 9) |
| The "29 browser end-to-end tests" and "32 production security checks" from the earlier session | Not in the repository, so not re-run | Replaced by the checks in section 3 |

**Documentation to correct before the next push** (not changed in this pass):
- The README status paragraph still says "No microphone access, audio, Gemini integration or real
  mutations yet", and its tech-stack table marks Cloud Run, Cloud Storage and Secret Manager as
  *planned*.
- [demo-readiness.md](demo-readiness.md) still says 7 tools, "dispatch logging, ticket creation:
  missing for the assistant", and "tool use by voice unverified".
- `frontend/scripts/live-audio-browser-check.mjs` has 7 stale expectations (section 3).
- The demo video's narration says "seven tools"; the backend now has 13.

---

## 8. Local startup and testing

```bash
cd vaanidesk
./scripts/setup.sh        # once: backend/.venv, npm install, local env files
./scripts/dev.sh          # backend :8000 + frontend :3000 (live voice off by default)
./scripts/check.sh        # full quality gate: ruff, format, mypy, pytest, eslint, typecheck, vitest, build

# Free rehearsal of the live assistant (typed stand-in, no Gemini): see 5.2

# Real-browser audio check (fake microphone, no Gemini; stop other `next dev` for this folder first)
cd frontend && node scripts/live-audio-browser-check.mjs     # expect 82/89 until the script is updated
```

Production smoke test (read-only; prints no secret):

```bash
API=https://vaanidesk-api-a725jtsckq-uc.a.run.app
SITE=https://vaanidesk-gamma.vercel.app
curl -s $API/health                                                    # {"status":"ok"}
curl -s -H "Origin: $SITE" $API/api/v1/access                          # passcode_required true, granted false
curl -s -o /dev/null -w '%{http_code}\n' -H "Origin: $SITE" $API/api/v1/demo/records   # 401
P="$(gcloud secrets versions access latest --secret vaanidesk-demo-passcode --project gen-lang-client-0036197297)"
curl -s -H "Origin: $SITE" -H "X-VaaniDesk-Passcode: $P" $API/api/v1/access   # granted true
unset P
```

---

## 9. Emergency stop and rollback

All of these change production. Run them only on purpose.

```bash
# Stop all new Gemini spending in about 30 s. The site keeps working without voice. (Creates a new revision.)
gcloud run services update vaanidesk-api --region us-central1 --project gen-lang-client-0036197297 \
  --update-env-vars LIVE_VOICE_ENABLED=false

# Undo that instantly by sending traffic back to the verified revision (no rebuild):
gcloud run services update-traffic vaanidesk-api --region us-central1 --project gen-lang-client-0036197297 \
  --to-revisions vaanidesk-api-00006-pj5=100

# Shut the backend down completely (the website then shows "could not reach the backend"):
gcloud run services delete vaanidesk-api --region us-central1 --project gen-lang-client-0036197297

# Frontend rollback (from vaanidesk/frontend): back to the current verified deployment
npx vercel rollback dpl_5DQGCipeHvJp3RuT3zx7WWtmo6Sj
```

- **Backend:** `00006` is the only correct backend revision. `00001`–`00005` were test revisions
  with test settings (for example, `00004` allowed 1 session per hour). **Do not roll back to them.**
- **Frontend:** the earlier `dpl_Be9DkJALQdsTwuG7uZWtvNNJ3K6G` predates the backend and would not
  work for judges.

---

## 10. Git state at the end of this pass

- Branch `main` at `dee4eff`. Nothing committed or pushed.
- `origin/main` is one commit ahead (`0370a15` "Add files via upload", no file changes). Rebase
  onto it before the next push.
- **Modified (27):**
  - Top level: `README.md`
  - Backend: `backend/.env.example`, `backend/app/api/deps.py`, `backend/app/api/router.py`,
    `backend/app/api/routes/voice.py`, `backend/app/core/config.py`, `backend/app/main.py`,
    `backend/app/schemas/actions.py`, `backend/app/schemas/live.py`,
    `backend/app/services/live/gemini.py`, `backend/tests/test_operations.py`
  - Docs: `docs/architecture.md`, `docs/demo-readiness.md`
  - Frontend: `frontend/src/app/(app)/layout.tsx`,
    `frontend/src/components/dispatches/dispatch-status-dialog.tsx`,
    `frontend/src/components/knowledge/ask-documents.tsx`,
    `frontend/src/components/system/integrations-overview.tsx`,
    `frontend/src/components/tickets/new-ticket.test.tsx`, `frontend/src/lib/activity.ts`,
    `frontend/src/lib/api/client.ts`, `frontend/src/lib/api/knowledge.ts`,
    `frontend/src/lib/api/operations.ts`, `frontend/src/lib/voice/live/connection.ts`,
    `frontend/src/lib/voice/live/copy.ts`, `frontend/src/lib/voice/live/machine.test.ts`,
    `frontend/src/lib/voice/live/machine.ts`, `frontend/src/lib/voice/live/protocol.ts`
- **New (12):**
  - Backend: `backend/.dockerignore`, `backend/.gcloudignore`, `backend/Dockerfile`,
    `backend/app/api/routes/access.py`, `backend/app/services/usage_limits.py`,
    `backend/tests/test_demo_access.py`, `backend/tests/test_usage_limits.py`
  - Frontend: `frontend/src/components/shared/demo-access-gate.tsx`,
    `frontend/src/lib/api/access.test.ts`, `frontend/src/lib/api/access.ts`
  - Other: `scripts/deploy-backend.sh`, `docs/final-hackathon-readiness.md` (this file)
- **Secrets check:** the real passcode appears in no file in the working tree, the demo-video folder
  or any git history. `backend/.env`, `frontend/.env.local` (which holds a Vercel OIDC token) and
  `frontend/.vercel` are Git-ignored, and `.env*` is also in `frontend/.vercelignore`.
