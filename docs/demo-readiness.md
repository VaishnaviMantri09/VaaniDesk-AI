# Demo readiness (Build with Google Gemini)

> **Historical record. VaaniDesk was decommissioned on 2026-12-17 and there is no hosted demo.** The free local
> rehearsal in section 2 still works. The paid voice test in section 3 needs your own Google Cloud project with
> billing enabled. The feature table is as of 2026-12-06 and partly out of date: the README's *Project status* is current.

What the demo can show today, how to run the one paid voice test, and what to say on stage.
Last updated 2026-12-06.

**Ground rules.** Every claim below is backed by an automated test or a real-browser run, or it
is labelled *unverified*. Real Gemini voice has had **one** paid session so far (2026-12-06, LIVE-AD9C4DA9).
Gemini answered, but it called no tools, so the voice lookup and the voice reorder are still
**unverified** until the test in section 3 passes.

---

## 1. Feature status

| Area | Status | What is true today |
| --- | --- | --- |
| Gemini Live voice session (mic → Gemini → spoken reply) | **Partial** | Real Vertex AI Live session (`gemini-3.8-live`, push-to-talk, 16 kHz in / 24 kHz out, transcription both ways). Opened and replied in the 2026-12-06 paid session. Tool use by voice is unverified. |
| Function calling (stock lookup, reorder, stock updates, SOP search, handoff) | **Partial** | 7 tools, all BLOCKING, run by the backend, never by the model. Proven offline and with a scripted model; unverified with real Gemini audio. |
| Read-back + explicit confirmation before any write | **Working** | The backend reads back product, quantity and action. Only the user's own clear yes (or the Confirm button) executes. "No", "wait", "yes but make it 50", "maybe" and numbers never execute. Tested in EN/HI/MR, including Hinglish. |
| Duplicate-action prevention | **Working** | One pending action at a time; a second Confirm finds nothing pending; a repeat reorder for the same product is refused; one handoff per session; no automatic retries or reconnects. |
| Results persisted and inspectable after the session | **Working** | Local JSON demo store (`backend/.demo-data/`, Git-ignored). The live page's **Saved in this demo** panel shows confirmed actions and handoffs. Conversations are **not recorded**: no transcript or audio is saved (the backend log keeps per-turn counts only). |
| Live transcript | **Working (offline / fake audio)**; *unverified with Gemini* | Shows the actual transcription chunks the backend receives. |
| Spoken replies | **Partial** | Playback is verified in Chrome with the local test chime. Gemini audio came back in the paid session. |
| Barge-in (talk over the reply) | **Partial** | Pressing talk stops playback at once and sends `activity_start`. In google-genai 3.7 the default `activity_handling` is `START_OF_ACTIVITY_INTERRUPTS`, so Gemini should cut its reply. Unverified with real Gemini. Push-to-talk only: no hands-free voice detection. |
| Reply language (Marathi / Hindi / English) | **Built, not verified with Gemini** | The live page's **Reply language** selector sets the session's language in the Gemini system instruction: replies, read-backs and tool-result explanations stay in that language for the whole session, and unclear phrases get a short clarifying question in it. Locked while a session runs. Confirmation words and product lookup handle Hinglish (tested). The offline stand-in replies in English only. No paid Gemini session has been run since this change. |
| Status indicators (listening / thinking / speaking / errors) | **Working** | Orb, status text, mic indicator; mic denied, no device, busy, unreachable, timeout, connection lost and model unavailable each have their own message. |
| SOP-grounded answers with citations | **Working (local)** | Local keyword (BM25) search over 8 sample SOPs plus uploaded `.md`/`.txt` files. It quotes passages verbatim, cites document and section, and says when the documents don't cover a question. |
| SOP upload | **Working (local)** | `/knowledge` page panel, or `POST /api/v1/knowledge/documents`. Markdown/text only, ≤100 KB, ≤20 files. No PDF or Word, so no page numbers: citations name the section. |
| Vertex AI Search / Vector Search / Gemini Embeddings | **Missing** | Not configured or used anywhere. |
| Human handoff | **Working (local)** | Voice ("I want to talk to a person") or the **Hand off to a person** button → read-back → confirm. Saves reason, intent and any waiting request (no transcript). By default **nobody is contacted**, and the UI says so. |
| Handoff to a real destination | **Partial** | Optional `HANDOFF_WEBHOOK_URL`: one POST, no retries, "delivered" only on HTTP 2xx. Tested against a local server only; no real destination is configured. |
| Reorder requests / out-of-stock reports | **Working (local demo)** | Saved as `simulated` records. No supplier, purchasing system or person is contacted. |
| Dispatch logging, ticket creation | **Missing** for the assistant | `/dispatches` and `/tickets` changes are simulated in the browser tab only; the assistant cannot read or write them. |
| CRM / ERP webhooks | **Missing** | No connection and no test system. |
| PWA install | **Partial** | Web manifest and icons only. No service worker (no offline mode). Installability not tested. |
| Cloud deployment (Cloud Run, Storage, Secret Manager) | **Decommissioned 2026-12-17** | Until then: backend on Cloud Run, frontend on Vercel, demo store in a private Cloud Storage bucket, passcode in Secret Manager (README, *Hosted demo*). Verified end to end on 2026-12-07, including a real Gemini voice session. No Firestore. Locally, live voice and the demo routes still accept this computer only. |
| Mobile voice | **Partial** | The deployed site was HTTPS with a reachable backend, so phone microphones were allowed. Layout checked at phone size (390 px); voice not yet tried on a real phone. |

## 2. Free rehearsal (no Gemini, no cost)

```bash
cd vaanidesk/backend
LIVE_VOICE_ENABLED=true LIVE_VOICE_MODE=offline DEMO_STORE_PATH=.demo-data/rehearsal.json \
  .venv/bin/uvicorn app.main:app --host 127.0.0.1 --port 8000
# second terminal
cd vaanidesk/frontend && npm run dev
```

Open http://localhost:3000/assistant/live, press **Start session** and type these exactly:

1. `How many exhaust fans do we have?` shows Exhaust fan 150 mm (FN-EXH-150): 12 pieces, low stock.
2. `reorder 100 pieces of exhaust fan` shows a card reading "Raise a reorder request for 100 pieces of Exhaust fan 150 mm (FN-EXH-150). Current stock is 12 pieces (low stock), reorder level 25 pieces."
3. `haan, kar do` gives "Done. Reorder request for 100 pieces of Exhaust fan 150 mm." **Saved in this demo** then shows WF-0001 "confirmed by the user's words “haan, kar do”".
4. `I want to talk to a person because the supplier is late` brings up the handoff card. Press **Confirm** and HO-0001 appears with "No supervisor or person was contacted."
5. Press **End session**. Nothing of the conversation itself is saved; only the confirmed actions and handoffs stay listed.

The same journey runs automatically in `backend/tests/test_voice_ws.py::test_offline_reorder_handoff_and_records_end_to_end`.

## 3. Paid voice test (needs your approval; billed to the Google Cloud project)

**Allow about 15 minutes, including about 3 minutes of billed session.** The session is capped at
180 s. I can't give a verified price for `gemini-3.8-live` audio; check Billing after the run.

1. **Start the backend in Gemini mode** with env vars (nothing in `backend/.env` changes):

   ```bash
   cd vaanidesk/backend
   LIVE_VOICE_ENABLED=true LIVE_VOICE_MODE=gemini LIVE_VOICE_MAX_SESSION_SECONDS=180 \
   DEMO_STORE_PATH=.demo-data/m5-voice-test.json \
     .venv/bin/uvicorn app.main:app --host 127.0.0.1 --port 8000
   ```

   Use a new store file name for every run; a repeat reorder for the same product is refused.
2. **Start the frontend:** `cd vaanidesk/frontend && npm run dev`. Open **Chrome** at
   http://localhost:3000/assistant/live. Use headphones, so the reply is not picked up by the mic.
3. Click **Start session once**. It is refused for free with "billed session" wording. Wait until the
   orange **Start billed Gemini session** button is no longer greyed out (1.5 s), then click it **once**. Allow
   the microphone when Chrome asks.
4. **Lookup.** Hold the round mic button with the mouse, say *"How many ceiling fans do we have?"*, and release.
   - Pass: your words appear in the transcript, then a tool line `check_product_stock · found`, then a
     spoken reply saying 84 pieces.
5. **Reorder.** Hold and say *"Raise a reorder request for one hundred exhaust fans."*
   - Pass: a card reads back 100 pieces of Exhaust fan 150 mm (FN-EXH-150), and Gemini asks whether to go ahead.
6. Hold and say *"Haan, kar do."* (or press **Confirm** on the card).
   - Pass: the card closes as "Confirmed and saved", and Gemini says it was saved in the local demo only.
7. *Optional, barge-in:* while Gemini is speaking, hold the mic button and say *"Stop."* Playback should stop at once.
8. Click **End session**, then press Ctrl+C in the backend terminal.
9. **Check the evidence**: **Saved in this demo** shows WF-0001 with your confirming words. The
   backend terminal's `Turn N done:` lines show the audio sent and received and the tools run
   (conversations are not saved, so there is no session transcript to check afterwards).

**If something fails, send me** the backend terminal's `Turn N done: sent … s of audio, heard … chars,
tools […], reply … s` lines (they contain counts, never your words) and a screenshot of the
transcript. Those lines separate the possible causes:
- `heard 0 chars`: Gemini received audio but transcribed nothing (microphone or level problem).
- `heard >0 chars, tools [none]`: the model skipped the tool. The prompt now insists on it; the next fix is a model or prompt change.
- `tools [propose_workflow=needs_confirmation, confirm_pending_action=not_confirmed]`: the yes was not recognised as clear. The transcript shows what was heard.

**Not retried automatically.** If the session drops, nothing reconnects. Start a new session only if you choose to.

## 4. Demo script (about 3 minutes)

| Say or do | Expected on screen |
| --- | --- |
| Start session, then Start billed Gemini session | Mode badge "Gemini Live · billed"; banner "Billed Gemini session in progress" |
| "How many ceiling fans do we have?" | Transcript, `check_product_stock · found`, spoken "84" |
| "Exhaust fan ka stock kitna hai?" (Hinglish) | `found`, 12 pieces, low stock (reply language may vary) |
| "Raise a reorder request for one hundred exhaust fans." | Confirmation card with the exact item, quantity and stock |
| "Yes, but make it fifty." | **Nothing saved**; Gemini asks again (a changed quantity is not a yes) |
| "Haan, kar do." | Card resolves "Confirmed and saved"; WF record in **Saved in this demo** |
| "What is the return window for damaged goods?" | Answer citing *Returns and replacement policy*, section name |
| "What is the maternity leave policy?" | "The company documents don't cover that" |
| Press **Hand off to a person**, then **Confirm** | HO record (reason and intent, no transcript); "No supervisor or person was contacted" |
| End session | Nothing of the conversation is saved; `Turn N done:` log lines show audio seconds and tools |

On stage, say **"saved in the local demo store"**. Do not say "ordered from the supplier" or "the supervisor was notified".

## 5. Browser, device and deployment notes

- **Tested:** Chrome for Testing with a fake microphone (automated: `node frontend/scripts/live-audio-browser-check.mjs`; 91/91 before this
  pass, **not yet re-run after it**: it needs every other `next dev` for this folder stopped first). **Not tested:** Safari, Firefox, Edge, real microphones and speakers (except the user's own paid run), and phones.
- **Microphone:** browsers allow it only on https or `http://localhost`. The page requests the browser's built-in echo cancellation, noise suppression and auto gain; nothing beyond that, and none of it has been tested in noise.
- **Local vs deployed:** locally, live voice and the demo/knowledge routes accept loopback connections only. A deployed backend accepts any browser that has the demo passcode (README, *Hosted demo*). `.env.example` files hold placeholders only; `HANDOFF_WEBHOOK_URL` is treated as a secret and never logged.
- **PWA:** manifest at `/manifest.webmanifest` with 192/512/maskable icons. There is no service worker, so no offline support and no install prompt guarantee.

## 6. PPT claims to label "planned" or remove until verified

- Any Vertex AI Search, Vector Search, Embeddings, RAG pipeline or Firestore claim. Today's SOP search is local keyword search.
- "Supports all regional languages". Only English, Hindi, Marathi and Hinglish are prompted and partly tested.
- "Works in noisy environments", "robust echo/noise cancellation", "sub-second latency". None are measured.
- "Integrates with CRM/ERP", "creates tickets", "logs dispatches". None exist for the assistant.
- "Escalates to a supervisor". Say "packages a handoff" unless a real webhook destination is configured and shown accepting it.
- "Installable PWA", "works on mobile". Neither is verified. ("Deployed on Cloud Run" was true until 2026-12-17; say "was deployed".)
- "Voice-to-action verified with Gemini". Keep as *pending* until section 3 passes.
