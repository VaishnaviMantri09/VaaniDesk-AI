# Voice stock lookup: diagnosis and the next paid test

## What happened on 2026-12-06 at 12:17 (session LIVE-AD9C4DA9)

The evidence is the backend log and the demo store from that run.

- The billing gate worked. Gemini opened at 12:17:10 and finished one turn at 12:17:31. The session was ended at 12:17:34.
- The audit has no `tool_call` entry. The backend audits every call it receives, including bad arguments and unknown tools. So the backend never received a standard Gemini tool call.
- What is not known: what Gemini heard, what it said, or whether it sent a tool request in some other shape. The code running then logged none of this and saved no transcript.

The most likely failure point is the model's decision (it answered without calling the tool) or the transcription (it misheard the question). The evidence can't tell these apart. Audio capture is unlikely to be the cause: the real-browser audio check passes, and Gemini did answer.

## Free checks (no Gemini, no cost)

From `backend/`:

```
.venv/bin/python -m scripts.simulate_gemini_tool_turn
```

The script feeds scripted Gemini messages through the real backend code. Every line is labelled SIMULATED. It covers seven cases: stock found, malformed arguments, unknown tool, tool error, no tool call, a function call inside the reply content, and no user transcript.

## Next paid test: checklist

1. Start the backend as in `docs/demo-readiness.md` §3, with a fresh `DEMO_STORE_PATH` file.
2. Use single clicks. Hold the talk button with the mouse, say "How many ceiling fans do we have?", then release.
3. Wait for the reply to finish, then press End session once.
4. Capture these things:
   - **Screenshot of the transcript.** It shows "You" (your words, as transcribed) and "VaaniDesk assistant · AI · Gemini Live" separately. If a stock card appears, it should say 84 pcs, PRD-013. A notice reading "No transcript of your words arrived" means Gemini sent no transcription.
   - **The backend log lines** containing `Turn 1 done:`, `Gemini asked for`, `Tool check_product_stock`, and `Gemini turn complete`. They contain counts and tool names only, never words.
   - **Note:** sessions are no longer saved (conversations are not recorded), so the log lines and the on-screen transcript during the session are the evidence.
   - **The store file** you named in `DEMO_STORE_PATH`.

## Reading the `Turn 1 done:` line

| What the line shows | Meaning | Next step |
|---|---|---|
| `sent 0.0 s of audio` | No microphone audio reached Gemini | Check the microphone and browser permission |
| `heard 0 chars` and audio sent | Gemini sent no transcription | Check the input transcription config; retry once with clearer speech |
| `heard N chars`, `tools [none]`, `notes [none]` | Gemini heard you but chose not to call the tool | Check the screenshot: was the question heard correctly? If yes, the prompt or tool description needs work |
| `notes [function_call_part:check_product_stock x1]` | Gemini asked for the tool in a shape the app doesn't run | Code change needed in `translate()` (`backend/app/services/live/gemini.py`) |
| `tools [check_product_stock=found]` | The lookup worked | Confirm the stock card says 84 pcs, then try the reorder step |
| `tools [check_product_stock=not_found]` or `=ambiguous` | The tool ran, but the words didn't match one product | Note the stock card's text; adjust the phrase or the matcher |
