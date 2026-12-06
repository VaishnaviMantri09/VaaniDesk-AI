"""Gemini Live typed-input probe, using the backend's exact session config and send call.

Dry run (the default): no credentials, no network, no cost.

    cd backend && .venv/bin/python -m scripts.gemini_text_probe

Prints the settings it would use and the two messages it would send: the session setup, built by
the backend's ``build_live_config`` and rendered offline with the SDK's own Vertex converter, and
one typed user turn, sent the way ``GeminiModelSession.send_text`` sends it.

Probe (billed), only with ``--send``:

    cd backend && .venv/bin/python -m scripts.gemini_text_probe --send

Opens ONE Gemini Live session, sends ONE typed turn, reads until the first ``turn_complete`` (or a
tool call, an error, or ``TIMEOUT_SECONDS``), then closes. No audio is sent, no tool is run, and
nothing is retried. Prints what came back and the token usage the server reports.

Reads ``backend/.env`` (``GOOGLE_CLOUD_PROJECT``, ``GOOGLE_CLOUD_REGION`` or
``GEMINI_LIVE_LOCATION``, ``GEMINI_LIVE_MODEL``). Does not need or change ``LIVE_VOICE_ENABLED``.
Never prints credentials, tokens or request headers.
"""

import argparse
import asyncio
import json
import sys
import time
import types as pytypes
from pathlib import Path
from typing import Any

import google.genai
from google import genai
from google.genai import _common, _live_converters, errors, live, types
from google.genai import _transformers as transformers

from app.core.config import Settings, get_settings
from app.services.live.gemini import GeminiModelSession, build_live_config, translate
from app.services.live.model import (
    AssistantAudio,
    AssistantTranscript,
    Interrupted,
    ToolCalls,
    TurnComplete,
    UserTranscript,
)

PROBE_TEXT = "Hello. Who are you? Please answer in one short sentence."
TIMEOUT_SECONDS = 30
MAX_MESSAGES = 400
ADC_PATH = Path.home() / ".config" / "gcloud" / "application_default_credentials.json"
OUTPUT_BYTES_PER_SECOND = 24_000 * 2


def _model_path(settings: Settings) -> str:
    """The model path as ``AsyncLive.connect`` builds it for Vertex."""
    stub = pytypes.SimpleNamespace(vertexai=True)
    model = transformers.t_model(stub, settings.gemini_live_model)  # type: ignore[arg-type]
    if model.startswith("publishers/"):
        project = settings.google_cloud_project or "<GOOGLE_CLOUD_PROJECT>"
        model = f"projects/{project}/locations/{settings.live_location}/{model}"
    return model


def render_setup(settings: Settings) -> dict[str, Any]:
    """The setup message ``connect`` sends, rendered offline (SDK internals; dry run only)."""
    stub = pytypes.SimpleNamespace(vertexai=True)
    config = asyncio.run(live._t_live_connect_config(stub, build_live_config()))  # type: ignore[arg-type]
    request = _common.convert_to_dict(
        _live_converters._LiveConnectParameters_to_vertex(
            api_client=stub,  # type: ignore[arg-type]
            from_object=types.LiveConnectParameters(
                model=_model_path(settings), config=config
            ).model_dump(exclude_none=True),
        )
    )
    del request["config"]
    rendered: dict[str, Any] = _common.encode_unserializable_types(request)
    return rendered


def render_typed_turn() -> dict[str, Any]:
    """The message ``GeminiModelSession.send_text`` produces, as the SDK encodes it for Vertex."""
    content = transformers.t_client_content(
        types.Content(role="user", parts=[types.Part(text=PROBE_TEXT)]), True
    ).model_dump(mode="json", exclude_none=True)
    return {"client_content": _common.convert_to_dict(content, convert_keys=True)}


def preflight(settings: Settings) -> bool:
    print("Gemini Live typed-input probe: DRY RUN (nothing is sent)\n")
    ready = True
    project = settings.google_cloud_project
    print(f"  google-genai       {google.genai.__version__}")
    print(f"  model              {settings.gemini_live_model}")
    print(f"  location           {settings.live_location}")
    print(f"  project            {project or 'MISSING: set GOOGLE_CLOUD_PROJECT in backend/.env'}")
    print(f"  ADC file present   {'yes' if ADC_PATH.is_file() else 'NO'}")
    print(f"  LIVE_VOICE_ENABLED {settings.live_voice_enabled} (not used by this probe)")
    if not project:
        ready = False
    if not ADC_PATH.is_file():
        print("    -> run: gcloud auth application-default login")
        ready = False

    setup = render_setup(settings)
    turn = render_typed_turn()
    print("\n1) Session setup message:\n")
    print(json.dumps(setup, indent=2, ensure_ascii=False))
    print("\n2) Typed user turn:\n")
    print(json.dumps(turn, indent=2, ensure_ascii=False))
    approx_tokens = (len(json.dumps(setup)) + len(PROBE_TEXT)) // 4
    print(
        f"\nInput is about {approx_tokens:,} text tokens (characters / 4, rough). Limits with "
        f"--send: 1 session, 1 typed turn, stop at turn_complete, tool call, error or "
        f"{TIMEOUT_SECONDS} s.\n"
    )
    print("READY to send." if ready else "NOT READY: fix the items above first.")
    return ready


async def probe(settings: Settings) -> bool:
    print(
        f"Gemini Live typed-input probe: SENDING (billed) to {settings.gemini_live_model} "
        f"in {settings.live_location}\n"
    )
    client = genai.Client(
        vertexai=True, project=settings.google_cloud_project, location=settings.live_location
    )
    started = time.monotonic()
    audio_bytes = 0
    reply: list[str] = []
    heard: list[str] = []
    tool_calls: list[str] = []
    usage: dict[str, Any] | None = None
    messages = 0
    turn_complete = interrupted = False
    error: str | None = None
    try:
        async with asyncio.timeout(TIMEOUT_SECONDS):
            async with client.aio.live.connect(
                model=settings.gemini_live_model, config=build_live_config()
            ) as session:
                print(f"  [{time.monotonic() - started:5.1f}s] connected, setup accepted")
                await GeminiModelSession(session).send_text(PROBE_TEXT)
                print(f"  [{time.monotonic() - started:5.1f}s] sent 1 typed turn: {PROBE_TEXT!r}")
                async for message in session.receive():
                    messages += 1
                    if message.usage_metadata is not None:
                        usage = message.usage_metadata.model_dump(mode="json", exclude_none=True)
                    for event in translate(message):
                        if isinstance(event, AssistantAudio):
                            audio_bytes += len(event.pcm16)
                        elif isinstance(event, AssistantTranscript):
                            reply.append(event.text)
                        elif isinstance(event, UserTranscript):
                            heard.append(event.text)
                        elif isinstance(event, ToolCalls):
                            tool_calls += [
                                f"{c.name}({json.dumps(c.arguments)})" for c in event.calls
                            ]
                        elif isinstance(event, Interrupted):
                            interrupted = True
                        elif isinstance(event, TurnComplete):
                            turn_complete = True
                    if turn_complete or tool_calls or messages >= MAX_MESSAGES:
                        break
    except TimeoutError:
        error = f"timed out after {TIMEOUT_SECONDS} s"
    except errors.APIError as exc:
        error = f"APIError {exc.code} {exc.status or ''}: {exc.message}"
    except Exception as exc:
        error = f"{type(exc).__name__}: {exc}"

    elapsed = time.monotonic() - started
    print(f"\n  messages received   {messages}")
    print(
        f"  audio received      {audio_bytes:,} bytes "
        f"(~{audio_bytes / OUTPUT_BYTES_PER_SECOND:.1f} s at 24 kHz)"
    )
    print(f"  reply transcript    {''.join(reply).strip() or '(none)'}")
    if heard:
        print(f"  input transcript    {''.join(heard).strip()}")
    if tool_calls:
        print(f"  tool calls (not run) {'; '.join(tool_calls)}")
    print(f"  interrupted         {interrupted}")
    print(f"  turn complete       {turn_complete}")
    print(f"  usage metadata      {json.dumps(usage) if usage else '(none reported)'}")
    print(f"  elapsed             {elapsed:.1f} s")
    passed = error is None and (turn_complete or bool(tool_calls))
    if error:
        print(f"\nFAIL: {error}")
    elif not passed:
        print("\nFAIL: no complete reply before the stream ended.")
    else:
        print("\nPASS: the model accepted the typed turn and answered.")
    return passed


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument(
        "--send", action="store_true", help="actually open one billed Gemini Live session"
    )
    args = parser.parse_args()
    settings = get_settings()
    if not args.send:
        return 0 if preflight(settings) else 1
    if not settings.google_cloud_project:
        print("NOT SENT: set GOOGLE_CLOUD_PROJECT in backend/.env first.")
        return 1
    return 0 if asyncio.run(probe(settings)) else 1


if __name__ == "__main__":
    sys.exit(main())
