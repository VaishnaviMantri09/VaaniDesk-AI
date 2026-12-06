"""SIMULATED Gemini Live turns: free, local, no network. Nothing here is real Gemini output.

    cd backend && .venv/bin/python -m scripts.simulate_gemini_tool_turn            # every case
    cd backend && .venv/bin/python -m scripts.simulate_gemini_tool_turn stock_found

What is real and what is scripted:

- **Scripted (stands in for Gemini):** the server messages. Each case is a list of real
  ``google.genai`` ``LiveServerMessage`` objects (a transcription of the user, a ``tool_call``,
  a reply), replayed by ``ScriptedLiveSession`` in place of the SDK's ``AsyncSession``. The
  replies' words are fixed text written for the test: they are not derived from anything and
  are not what Gemini would say.
- **Real (the code under test):** everything from there on. ``GeminiModelSession`` and
  ``translate`` (``app/services/live/gemini.py``) read the messages exactly as they read
  Gemini's, ``LiveConversation`` runs the turn, the toolbox runs the tool against the sample
  inventory, and the results go back through ``send_tool_response``. The "browser" is a fake
  channel that records what the live page would receive.

Each case prints, labelled SIMULATED: what the scripted model sent, which tools the backend ran
and what it answered, what the page would show (user words, assistant words and tool results,
separately), the audit entries, the saved session record and the backend's log lines. The store
is a throwaway file in a temporary folder, never ``backend/.demo-data``. Exit code 0 when every
case behaved as expected.

The tests in ``tests/test_gemini_tool_turn.py`` run the same cases with assertions.
"""

import argparse
import asyncio
import json
import logging
import sys
import tempfile
from collections.abc import AsyncIterator, Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from google.genai import types

from app.schemas.actions import DemoStoreState, SessionSummary
from app.services.assistant_tools import AssistantToolbox
from app.services.demo_store import DemoStore, DemoStoreError
from app.services.live.conversation import ClientFrame, LiveConversation
from app.services.live.gemini import GeminiModelSession

LABEL = "SIMULATED (scripted messages, not Gemini)"
SESSION_ID = "SIM-0001"
RECORD_MODE = "simulated_gemini_messages"
"""The mode written on the session record, so a simulated session is never shown as Gemini."""

SILENCE_FRAME = b"\x00\x00" * 1600  # 0.1 s of 16 kHz PCM16 silence: only bytes, no speech

Turn = list[types.LiveServerMessage]


# --- Scripted server messages (real SDK types) ---


def heard(text: str) -> types.LiveServerMessage:
    """The model's transcription of the user's words."""
    return types.LiveServerMessage(
        server_content=types.LiveServerContent(
            input_transcription=types.Transcription(text=text, finished=True)
        )
    )


def tool_call(name: str, args: dict[str, Any] | None, call_id: str = "call-1") -> Turn:
    return [
        types.LiveServerMessage(
            tool_call=types.LiveServerToolCall(
                function_calls=[types.FunctionCall(id=call_id, name=name, args=args)]
            )
        )
    ]


def reply(text: str) -> Turn:
    """A scripted spoken reply: a little audio, its transcription, then the end of the turn."""
    return [
        types.LiveServerMessage(
            server_content=types.LiveServerContent(
                model_turn=types.Content(
                    role="model",
                    parts=[
                        types.Part(
                            inline_data=types.Blob(
                                data=b"\x01\x00" * 240, mime_type="audio/pcm;rate=24000"
                            )
                        )
                    ],
                ),
                output_transcription=types.Transcription(text=text),
            )
        ),
        types.LiveServerMessage(server_content=types.LiveServerContent(turn_complete=True)),
    ]


def function_call_in_content(name: str, args: dict[str, Any]) -> Turn:
    """A function call inside the reply's content instead of a ``tool_call`` message."""
    return [
        types.LiveServerMessage(
            server_content=types.LiveServerContent(
                model_turn=types.Content(
                    role="model",
                    parts=[types.Part(function_call=types.FunctionCall(name=name, args=args))],
                )
            )
        ),
        types.LiveServerMessage(server_content=types.LiveServerContent(turn_complete=True)),
    ]


class ScriptedLiveSession:
    """Stands in for the SDK's ``AsyncSession``: replays scripted turns, records what is sent.

    Like the SDK, each ``receive()`` call yields one batch of messages and then stops. A batch
    is released when the user's turn ends (``activity_end``, or a typed turn) and after each
    tool response, in script order.
    """

    def __init__(self, on_user_turn: list[Turn], after_tool_response: list[Turn]) -> None:
        self._on_user_turn = list(on_user_turn)
        self._after_tools = list(after_tool_response)
        self._inbox: asyncio.Queue[Turn | None] = asyncio.Queue()
        self.sent: list[tuple[str, dict[str, Any]]] = []

    async def send_realtime_input(self, **kwargs: Any) -> None:
        self.sent.append(("realtime_input", kwargs))
        if kwargs.get("activity_end") is not None and self._on_user_turn:
            self._inbox.put_nowait(self._on_user_turn.pop(0))

    async def send_client_content(self, **kwargs: Any) -> None:
        self.sent.append(("client_content", kwargs))
        if kwargs.get("turn_complete") and self._on_user_turn:
            self._inbox.put_nowait(self._on_user_turn.pop(0))

    async def send_tool_response(self, **kwargs: Any) -> None:
        self.sent.append(("tool_response", kwargs))
        if self._after_tools:
            self._inbox.put_nowait(self._after_tools.pop(0))

    async def receive(self) -> AsyncIterator[types.LiveServerMessage]:
        turn = await self._inbox.get()
        if turn is None:
            return
        for message in turn:
            yield message

    def tool_responses(self) -> list[types.FunctionResponse]:
        return [
            r for kind, kw in self.sent if kind == "tool_response" for r in kw["function_responses"]
        ]


class _RecordingBrowser:
    def __init__(self) -> None:
        self.inbox: asyncio.Queue[ClientFrame] = asyncio.Queue()
        self.json: list[dict[str, Any]] = []
        self.audio_bytes = 0
        self._arrived = asyncio.Event()

    async def send_json(self, data: dict[str, object]) -> None:
        self.json.append(data)
        self._arrived.set()

    async def send_bytes(self, data: bytes) -> None:
        self.audio_bytes += len(data)

    async def receive(self) -> ClientFrame:
        return await self.inbox.get()

    def send(self, message: dict[str, object] | bytes) -> None:
        self.inbox.put_nowait(message if isinstance(message, bytes) else json.dumps(message))

    async def until(self, kind: str) -> None:
        async with asyncio.timeout(3):
            while not any(m["type"] == kind for m in self.json):
                self._arrived.clear()
                await self._arrived.wait()


class _BrokenStore(DemoStore):
    """A store whose reads fail, for the "tool error" case. Audit writes still work."""

    def snapshot(self) -> DemoStoreState:
        raise DemoStoreError("simulated unreadable demo store")


class _Capture(logging.Handler):
    def __init__(self) -> None:
        super().__init__(logging.INFO)
        self.lines: list[str] = []

    def emit(self, record: logging.LogRecord) -> None:
        self.lines.append(f"{record.name}: {record.getMessage()}")


# --- Cases ---


@dataclass(frozen=True)
class Case:
    name: str
    description: str
    on_user_turn: list[Turn]
    after_tool_response: list[Turn] = field(default_factory=list)
    broken_store: bool = False
    expect_tools: tuple[tuple[str, str], ...] = ()
    """(tool name, outcome) the backend should run, in order."""


CASES: tuple[Case, ...] = (
    Case(
        "stock_found",
        "The user asks about ceiling fans; the model calls check_product_stock correctly.",
        on_user_turn=[
            [
                heard("How many ceiling fans do we have?"),
                *tool_call("check_product_stock", {"query": "ceiling fans"}),
            ]
        ],
        after_tool_response=[reply("We have 84 ceiling fans in stock.")],
        expect_tools=(("check_product_stock", "found"),),
    ),
    Case(
        "malformed_arguments",
        "The model calls check_product_stock with a wrong argument name.",
        on_user_turn=[
            [
                heard("How many ceiling fans do we have?"),
                *tool_call("check_product_stock", {"product": "ceiling fans"}),
            ]
        ],
        after_tool_response=[reply("Sorry, which product did you mean?")],
        expect_tools=(("check_product_stock", "invalid_input"),),
    ),
    Case(
        "unknown_tool",
        "The model asks for a tool the backend does not have.",
        on_user_turn=[
            [heard("Where is dispatch D-1?"), *tool_call("check_delivery_status", {"id": "D-1"})]
        ],
        after_tool_response=[reply("I can't check deliveries here.")],
        expect_tools=(("check_delivery_status", "error"),),
    ),
    Case(
        "tool_error",
        "check_product_stock runs but the demo store cannot be read.",
        on_user_turn=[
            [
                heard("How many ceiling fans do we have?"),
                *tool_call("check_product_stock", {"query": "ceiling fans"}),
            ]
        ],
        after_tool_response=[reply("I couldn't check the stock right now.")],
        broken_store=True,
        expect_tools=(("check_product_stock", "error"),),
    ),
    Case(
        "no_tool_call",
        "The model answers without calling any tool (one possible account of the 12:17 paid test).",
        on_user_turn=[
            [heard("How many ceiling fans do we have?"), *reply("Let me think about that.")]
        ],
    ),
    Case(
        "function_call_in_content",
        "The model puts the function call inside its reply content, not in a tool_call message.",
        on_user_turn=[
            [
                heard("How many ceiling fans do we have?"),
                *function_call_in_content("check_product_stock", {"query": "ceiling fans"}),
            ]
        ],
    ),
    Case(
        "no_user_transcript",
        "The model replies but never sends a transcription of the user's words.",
        on_user_turn=[reply("Could you say that again?")],
    ),
)


@dataclass
class CaseReport:
    case: Case
    browser: list[dict[str, Any]]
    tool_responses: list[types.FunctionResponse]
    audit: list[dict[str, Any]]
    record: SessionSummary
    log_lines: list[str]
    end_reason: str

    def tools_run(self) -> list[tuple[str, str]]:
        return [(m["name"], m["outcome"]) for m in self.browser if m["type"] == "tool"]

    def problems(self) -> list[str]:
        problems: list[str] = []
        if tuple(self.tools_run()) != self.case.expect_tools:
            problems.append(
                f"tools run {self.tools_run()} != expected {list(self.case.expect_tools)}"
            )
        if len(self.tool_responses) != len(self.case.expect_tools):
            problems.append(
                f"{len(self.tool_responses)} tool responses sent, "
                f"expected {len(self.case.expect_tools)}"
            )
        if not any(m["type"] == "turn_complete" for m in self.browser):
            problems.append("the turn never completed")
        if self.end_reason != "client_ended":
            problems.append(f"session ended with {self.end_reason}")
        return problems


def run_case(case: Case, folder: Path) -> CaseReport:
    """Runs one case through the real Gemini adapter, conversation and toolbox."""
    store_cls: Callable[[Path], DemoStore] = _BrokenStore if case.broken_store else DemoStore
    store = store_cls(folder / f"{case.name}.json")
    toolbox = AssistantToolbox(store, SESSION_ID, mode=RECORD_MODE)
    fake = ScriptedLiveSession(case.on_user_turn, case.after_tool_response)
    browser = _RecordingBrowser()
    capture = _Capture()
    app_logger = logging.getLogger("app")
    previous_level = app_logger.level
    app_logger.addHandler(capture)
    app_logger.setLevel(logging.INFO)

    async def main() -> str:
        conversation = LiveConversation(
            model=GeminiModelSession(fake),
            toolbox=toolbox,
            browser=browser,
            mode="gemini",  # the Gemini code path; this value only goes into the Ready message
            max_session_seconds=10,
        )
        task = asyncio.create_task(conversation.run(browser.receive))
        await browser.until("ready")
        browser.send({"type": "audio_start"})
        browser.send(SILENCE_FRAME)
        browser.send({"type": "audio_end"})
        await browser.until("turn_complete")
        browser.send({"type": "end"})
        return await asyncio.wait_for(task, timeout=5)

    try:
        end_reason = asyncio.run(main())
    finally:
        app_logger.removeHandler(capture)
        app_logger.setLevel(previous_level)

    state = DemoStore(store.path).snapshot()
    assert toolbox.session_summary is not None, "the session ended without a summary"
    return CaseReport(
        case=case,
        browser=browser.json,
        tool_responses=fake.tool_responses(),
        audit=[entry.model_dump(mode="json") for entry in state.audit],
        record=toolbox.session_summary,
        log_lines=capture.lines,
        end_reason=end_reason,
    )


def print_report(report: CaseReport) -> None:
    c = report.case
    print(f"\n=== {LABEL} — case {c.name} ===")
    print(f"  {c.description}")
    print("  Page would show (user and assistant kept apart):")
    for m in report.browser:
        if m["type"] == "transcript":
            who = (
                "You [scripted transcription]"
                if m["role"] == "user"
                else "Assistant [scripted text, not Gemini]"
            )
            print(f"    {who}: {m['text']}")
        elif m["type"] == "tool":
            print(
                f"    Tool {m['name']} -> {m['outcome']}"
                + (f"  result={json.dumps(m['result'])}" if m.get("result") else "")
            )
    if not any(m["type"] == "transcript" and m["role"] == "user" for m in report.browser):
        print("    (no transcription of the user's words arrived; the page says so)")
    print("  Sent back to the scripted model (send_tool_response):")
    for r in report.tool_responses or []:
        print(f"    id={r.id} name={r.name} response={json.dumps(r.response)}")
    if not report.tool_responses:
        print("    nothing (no tool was run)")
    print("  Audit:", ", ".join(f"{a['event']}({a['summary']})" for a in report.audit))
    rec = report.record
    tools = [(t.name, t.outcome, t.summary) for t in rec.tool_calls]
    print(
        f"  Session summary (in memory, not saved): mode={rec.mode}, tool calls={tools}, "
        f"untranscribed turns={rec.untranscribed_turns}, notes={rec.metrics.model_notes}"
    )
    print("  Backend log (counts and names only):")
    for line in report.log_lines:
        if "demo_store" not in line:
            print(f"    {line}")
    problems = report.problems()
    print("  RESULT:", "as expected" if not problems else "; ".join(problems))


def main(argv: list[str] | None = None) -> int:
    names = [case.name for case in CASES]
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    parser.add_argument("case", nargs="?", choices=[*names, "all"], default="all")
    args = parser.parse_args(argv)
    chosen = CASES if args.case == "all" else tuple(c for c in CASES if c.name == args.case)
    print(f"{LABEL}. No network, no Google credentials, no billing. Store: a temporary folder.")
    failures = 0
    with tempfile.TemporaryDirectory(prefix="vaanidesk-sim-") as folder:
        for case in chosen:
            report = run_case(case, Path(folder))
            print_report(report)
            failures += bool(report.problems())
    print(f"\n{LABEL}: {len(chosen) - failures}/{len(chosen)} cases as expected.")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
