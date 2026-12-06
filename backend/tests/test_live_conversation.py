"""The conversation runner, driven by a scripted fake model and a fake browser."""

import asyncio
import json
from collections.abc import AsyncIterator, Awaitable, Callable
from datetime import timedelta
from itertools import count
from pathlib import Path
from typing import Any

import pytest

from app.schemas.live import MAX_AUDIO_FRAME_BYTES, MAX_AUDIO_SECONDS_PER_TURN
from app.services.assistant_tools import AssistantToolbox
from app.services.demo_store import DemoStore
from app.services.live import conversation as conversation_module
from app.services.live.conversation import ClientFrame, LiveConversation
from app.services.live.model import (
    AssistantAudio,
    AssistantTranscript,
    InputKind,
    Interrupted,
    ModelClosed,
    ModelEvent,
    ModelUnavailable,
    ToolCallRequest,
    ToolCallResult,
    ToolCalls,
    TurnComplete,
    UserTranscript,
)

RECEIVE_20 = {
    "product": "PRD-002",
    "adjustment": "received",
    "quantity": 20,
    "reason": "supplier delivery",
}

Script = Callable[["FakeModel"], list[ModelEvent]]


class FakeModel:
    """Plays scripted events when it gets input; records everything sent to it."""

    def __init__(self, accepts: frozenset[InputKind] = frozenset({"text", "audio"})) -> None:
        self._accepts = accepts
        self.queue: asyncio.Queue[ModelEvent | Exception] = asyncio.Queue()
        self.sent: list[tuple[str, Any]] = []
        self.on_text: dict[str, list[ModelEvent]] = {}
        self.on_audio_end: list[list[ModelEvent]] = []
        self.after_tools: list[list[ModelEvent]] = []

    @property
    def accepts(self) -> frozenset[InputKind]:
        return self._accepts

    async def _play(self, events: list[ModelEvent]) -> None:
        for event in events:
            await self.queue.put(event)

    async def send_text(self, text: str) -> None:
        self.sent.append(("text", text))
        await self._play(self.on_text.get(text, []))

    async def start_audio(self) -> None:
        self.sent.append(("start_audio", None))

    async def send_audio(self, pcm16: bytes) -> None:
        self.sent.append(("audio", pcm16))

    async def end_audio(self) -> None:
        self.sent.append(("end_audio", None))
        if self.on_audio_end:
            await self._play(self.on_audio_end.pop(0))

    async def send_tool_results(self, results: list[ToolCallResult]) -> None:
        self.sent.append(("tool_results", results))
        if self.after_tools:
            await self._play(self.after_tools.pop(0))

    async def send_notice(self, text: str) -> None:
        self.sent.append(("notice", text))

    async def events(self) -> AsyncIterator[ModelEvent]:
        while True:
            item = await self.queue.get()
            if isinstance(item, Exception):
                raise item
            yield item

    def sent_of(self, kind: str) -> list[Any]:
        return [value for k, value in self.sent if k == kind]


class FakeBrowser:
    def __init__(self) -> None:
        self.inbox: asyncio.Queue[ClientFrame] = asyncio.Queue()
        self.json: list[dict[str, Any]] = []
        self.audio: list[bytes] = []
        self._arrived = asyncio.Event()

    async def send_json(self, data: dict[str, object]) -> None:
        self.json.append(data)
        self._arrived.set()

    async def send_bytes(self, data: bytes) -> None:
        self.audio.append(data)

    async def receive(self) -> ClientFrame:
        return await self.inbox.get()

    def send(self, message: dict[str, object] | bytes | None) -> None:
        frame: ClientFrame = (
            message if message is None or isinstance(message, bytes) else json.dumps(message)
        )
        self.inbox.put_nowait(frame)

    def of_type(self, kind: str) -> list[dict[str, Any]]:
        return [m for m in self.json if m["type"] == kind]

    async def until(self, kind: str, n: int = 1) -> dict[str, Any]:
        async with asyncio.timeout(2):
            while len(self.of_type(kind)) < n:
                self._arrived.clear()
                await self._arrived.wait()
        return self.of_type(kind)[n - 1]


class Harness:
    def __init__(self, tmp_path: Path, model: FakeModel, **toolbox_options: Any) -> None:
        ids = count(1)
        self.store = DemoStore(tmp_path / "store.json")
        self.toolbox = AssistantToolbox(
            self.store, "S-1", new_action_id=lambda: f"ACT-{next(ids)}", **toolbox_options
        )
        self.model = model
        self.browser = FakeBrowser()

    def run(self, scenario: Callable[["Harness"], Awaitable[None]], max_seconds: float = 5) -> str:
        async def main() -> str:
            conversation = LiveConversation(
                model=self.model,
                toolbox=self.toolbox,
                browser=self.browser,
                mode="gemini",
                max_session_seconds=max_seconds,
            )
            task = asyncio.create_task(conversation.run(self.browser.receive))
            await scenario(self)
            return await asyncio.wait_for(task, timeout=max_seconds + 2)

        return asyncio.run(main())


def _propose_call() -> ToolCalls:
    return ToolCalls((ToolCallRequest("c1", "propose_stock_update", dict(RECEIVE_20)),))


def _confirm_call() -> ToolCalls:
    return ToolCalls((ToolCallRequest("c2", "confirm_pending_action", {"action_id": "ACT-1"}),))


def _readback() -> list[ModelEvent]:
    return [AssistantTranscript("Shall I go ahead?"), TurnComplete()]


# --- Voice: the user's own transcribed yes executes ---


def test_spoken_yes_executes_through_the_gate(tmp_path: Path) -> None:
    model = FakeModel()
    model.on_audio_end = [
        [UserTranscript("twenty coils came in, supplier delivery"), _propose_call()],
        [UserTranscript("Haan,"), UserTranscript(" kar do."), _confirm_call()],
    ]
    model.after_tools = [_readback(), [AssistantTranscript("Done."), TurnComplete()]]
    h = Harness(tmp_path, model)

    async def scenario(h: Harness) -> None:
        b = h.browser
        b.send({"type": "audio_start"})
        b.send(b"\x01\x00" * 160)
        b.send({"type": "audio_end"})
        card = await b.until("pending_action")
        assert card["action"]["action_id"] == "ACT-1"
        b.send({"type": "audio_start"})
        b.send({"type": "audio_end"})
        await b.until("action_resolved")
        b.send({"type": "end"})

    assert h.run(scenario) == "client_ended"

    resolved = h.browser.of_type("action_resolved")[0]
    assert (resolved["action_id"], resolved["outcome"]) == ("ACT-1", "executed")
    record = h.store.snapshot().stock_adjustments[0]
    assert record.confirmation_text == "Haan, kar do."
    assert model.sent_of("audio") == [b"\x01\x00" * 160]
    [results] = model.sent_of("tool_results")[1:]
    assert results[0].result["outcome"] == "executed"
    assert [m["text"] for m in h.browser.of_type("transcript") if m["role"] == "user"] == [
        "twenty coils came in, supplier delivery",
        "Haan,",
        " kar do.",
    ]


def test_a_model_that_confirms_on_its_own_executes_nothing(tmp_path: Path) -> None:
    # The model proposes and confirms in one go, before the user has answered the read-back.
    model = FakeModel()
    model.on_text["add twenty coils, supplier delivery"] = [_propose_call()]
    model.after_tools = [[_confirm_call()], _readback()]
    h = Harness(tmp_path, model)

    async def scenario(h: Harness) -> None:
        h.browser.send({"type": "text", "text": "add twenty coils, supplier delivery"})
        await h.browser.until("turn_complete")
        h.browser.send({"type": "end"})

    h.run(scenario)

    confirm = model.sent_of("tool_results")[1][0]
    assert confirm.result["outcome"] == "not_confirmed"
    assert h.store.snapshot().stock_adjustments == []
    # Ending the session cancels the pending action and removes its card.
    resolved = h.browser.of_type("action_resolved")[-1]
    assert (resolved["outcome"], resolved["result"]["reason"]) == ("cancelled", "session_ended")


def test_every_call_in_a_batch_gets_one_response(tmp_path: Path) -> None:
    # Tools are BLOCKING in Gemini mode: the model waits until every call in a batch is answered,
    # so each call (even an unknown tool) gets exactly one result, sent back together, in order.
    model = FakeModel()
    model.on_text["two things"] = [
        ToolCalls(
            (
                ToolCallRequest("c1", "check_product_stock", {"query": "PRD-002"}),
                ToolCallRequest("c2", "launch_rocket", {}),
                ToolCallRequest("c3", "confirm_pending_action", {"action_id": "ACT-9"}),
            )
        )
    ]
    model.after_tools = [[AssistantTranscript("Here you go."), TurnComplete()]]
    h = Harness(tmp_path, model)

    async def scenario(h: Harness) -> None:
        h.browser.send({"type": "text", "text": "two things"})
        await h.browser.until("turn_complete")
        h.browser.send({"type": "end"})

    h.run(scenario)

    [results] = model.sent_of("tool_results")
    assert [(r.call_id, r.name) for r in results] == [
        ("c1", "check_product_stock"),
        ("c2", "launch_rocket"),
        ("c3", "confirm_pending_action"),
    ]
    assert [r.result["outcome"] for r in results] == ["found", "error", "no_pending_action"]
    assert h.store.snapshot().stock_adjustments == []


# --- The buttons ---


def test_confirm_button_executes_and_tells_the_model(tmp_path: Path) -> None:
    model = FakeModel()
    model.on_text["add twenty coils"] = [_propose_call()]
    model.after_tools = [_readback()]
    h = Harness(tmp_path, model)

    async def scenario(h: Harness) -> None:
        b = h.browser
        b.send({"type": "text", "text": "add twenty coils"})
        await b.until("pending_action")
        b.send({"type": "confirm_action", "action_id": "ACT-999"})
        await b.until("error")
        b.send({"type": "confirm_action", "action_id": "ACT-1"})
        await b.until("action_resolved")
        b.send({"type": "end"})

    h.run(scenario)

    assert h.browser.of_type("error")[0]["code"] == "action_not_pending"
    assert h.browser.of_type("action_resolved")[0]["result"]["confirmed_via"] == "button"
    [notice] = model.sent_of("notice")
    assert "pressed Confirm" in notice and "ACT-1" in notice
    assert len(h.store.snapshot().stock_adjustments) == 1


def test_cancel_button(tmp_path: Path) -> None:
    model = FakeModel()
    model.on_text["add twenty coils"] = [_propose_call()]
    model.after_tools = [_readback()]
    h = Harness(tmp_path, model)

    async def scenario(h: Harness) -> None:
        h.browser.send({"type": "text", "text": "add twenty coils"})
        await h.browser.until("pending_action")
        h.browser.send({"type": "cancel_action", "action_id": "ACT-1"})
        await h.browser.until("action_resolved")
        h.browser.send(None)

    assert h.run(scenario) == "client_disconnected"
    assert h.browser.of_type("action_resolved")[0]["outcome"] == "cancelled"
    assert h.store.snapshot().stock_adjustments == []


# --- Expiry ---


def test_pending_action_expires(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(conversation_module, "EXPIRY_CHECK_SECONDS", 0.01)
    model = FakeModel()
    model.on_text["add twenty coils"] = [_propose_call()]
    model.after_tools = [_readback()]
    h = Harness(tmp_path, model, ttl=timedelta(milliseconds=50))

    async def scenario(h: Harness) -> None:
        h.browser.send({"type": "text", "text": "add twenty coils"})
        await h.browser.until("action_resolved")
        h.browser.send({"type": "end"})

    h.run(scenario)

    assert h.browser.of_type("action_resolved")[0]["outcome"] == "expired"
    assert "expired" in model.sent_of("notice")[0]


# --- Forwarding and input checks ---


def test_model_output_is_forwarded(tmp_path: Path) -> None:
    model = FakeModel()
    model.on_text["hi"] = [
        AssistantAudio(b"\x00\x01" * 10),
        AssistantTranscript("Hello"),
        Interrupted(),
        TurnComplete(),
    ]
    h = Harness(tmp_path, model)

    async def scenario(h: Harness) -> None:
        h.browser.send({"type": "text", "text": "hi"})
        await h.browser.until("turn_complete")
        h.browser.send({"type": "end"})

    h.run(scenario)

    assert h.browser.audio == [b"\x00\x01" * 10]
    types = [m["type"] for m in h.browser.json]
    assert types == [
        "ready",
        "transcript",
        "transcript",
        "interrupted",
        "turn_complete",
        "ended",
    ]
    assert h.browser.json[0]["accepts"] == ["audio", "text"]


@pytest.mark.parametrize(
    ("frames", "code"),
    [
        (["not json"], "invalid_message"),
        ([{"type": "dance"}], "invalid_message"),
        ([{"type": "text", "text": ""}], "invalid_message"),
        ([{"type": "text", "text": "x" * 501}], "invalid_message"),
        ([{"type": "text", "text": "x" * 4000 + "é" * 100}], "frame_too_large"),
        ([b"\x00\x00"], "audio_outside_turn"),
        ([{"type": "audio_start"}, b"\x00"], "frame_too_large"),  # half a sample
        ([{"type": "audio_start"}, b"\x00" * (MAX_AUDIO_FRAME_BYTES + 2)], "frame_too_large"),
    ],
)
def test_bad_frames_get_an_error_not_a_crash(
    tmp_path: Path, frames: list[dict[str, object] | str | bytes], code: str
) -> None:
    h = Harness(tmp_path, FakeModel())

    async def scenario(h: Harness) -> None:
        for frame in frames:
            if isinstance(frame, str):
                h.browser.inbox.put_nowait(frame)
            else:
                h.browser.send(frame)
        await h.browser.until("error")
        h.browser.send({"type": "end"})

    assert h.run(scenario) == "client_ended"
    assert h.browser.of_type("error")[0]["code"] == code


def test_a_turn_longer_than_the_limit_is_ended(tmp_path: Path) -> None:
    model = FakeModel()
    h = Harness(tmp_path, model)
    second = b"\x00" * 32_000

    async def scenario(h: Harness) -> None:
        h.browser.send({"type": "audio_start"})
        for _ in range(MAX_AUDIO_SECONDS_PER_TURN + 1):
            h.browser.send(second)
        await h.browser.until("error")
        h.browser.send({"type": "end"})

    h.run(scenario)

    assert h.browser.of_type("error")[0]["code"] == "audio_too_long"
    assert len(model.sent_of("audio")) == MAX_AUDIO_SECONDS_PER_TURN
    assert model.sent_of("end_audio") == [None]


def test_input_the_model_does_not_take_is_refused(tmp_path: Path) -> None:
    model = FakeModel(accepts=frozenset({"audio"}))
    h = Harness(tmp_path, model)

    async def scenario(h: Harness) -> None:
        h.browser.send({"type": "text", "text": "hello"})
        await h.browser.until("error")
        h.browser.send({"type": "end"})

    h.run(scenario)

    assert h.browser.of_type("error")[0]["code"] == "text_not_supported"
    assert model.sent_of("text") == []


# --- How sessions end ---


def test_time_limit(tmp_path: Path) -> None:
    h = Harness(tmp_path, FakeModel())

    async def scenario(h: Harness) -> None:
        return None

    assert h.run(scenario, max_seconds=0.2) == "time_limit"
    assert h.browser.json[-1] == {"type": "ended", "reason": "time_limit"}


def test_turn_limit(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(conversation_module, "MAX_USER_TURNS", 2)
    h = Harness(tmp_path, FakeModel())

    async def scenario(h: Harness) -> None:
        for _ in range(3):
            h.browser.send({"type": "text", "text": "hi"})

    assert h.run(scenario) == "turn_limit"
    assert h.model.sent_of("text") == ["hi", "hi"]


def test_model_closing_ends_the_session(tmp_path: Path) -> None:
    model = FakeModel()
    model.on_text["bye"] = [ModelClosed("provider closed")]
    h = Harness(tmp_path, model)

    async def scenario(h: Harness) -> None:
        h.browser.send({"type": "text", "text": "bye"})

    assert h.run(scenario) == "model_closed"


def test_model_failure_ends_the_session(tmp_path: Path) -> None:
    model = FakeModel()
    h = Harness(tmp_path, model)

    async def scenario(h: Harness) -> None:
        await h.model.queue.put(ModelUnavailable("connection lost"))

    assert h.run(scenario) == "model_error"
    events = [a.event for a in h.store.snapshot().audit]
    assert events[-1] == "session_ended"


# --- Demo readiness: the spoken-yes race, duplicates, the session record, handoff ---

REORDER_100 = {"workflow": "reorder_request", "product": "exhaust fans", "quantity": 100}


def _reorder_call() -> ToolCalls:
    return ToolCalls((ToolCallRequest("c1", "propose_workflow", dict(REORDER_100)),))


async def _speak(h: Harness, pcm: bytes = b"\x01\x00" * 160) -> None:
    h.browser.send({"type": "audio_start"})
    h.browser.send(pcm)
    h.browser.send({"type": "audio_end"})


def test_a_yes_transcribed_after_the_confirm_call_still_executes(tmp_path: Path) -> None:
    # Gemini asks to confirm before the transcription of the user's "yes" reaches the backend.
    # The backend waits for it instead of judging an empty reply.
    model = FakeModel()
    model.on_audio_end = [
        [UserTranscript("Raise a reorder for one hundred exhaust fans", True), _reorder_call()],
        [_confirm_call()],
    ]
    model.after_tools = [_readback(), [AssistantTranscript("Done."), TurnComplete()]]
    h = Harness(tmp_path, model)

    async def scenario(h: Harness) -> None:
        await _speak(h)
        await h.browser.until("pending_action")
        await _speak(h)
        await asyncio.sleep(0.3)  # the transcription arrives late
        await model.queue.put(UserTranscript("Haan, kar do.", finished=True))
        await h.browser.until("action_resolved")
        h.browser.send({"type": "end"})

    h.run(scenario)

    [run] = h.store.snapshot().workflow_runs
    assert (run.workflow, run.product_id, run.quantity) == ("reorder_request", "PRD-014", 100)
    assert run.confirmation_text == "Haan, kar do."
    assert run.confirmed_via == "voice"


def test_a_spoken_reply_that_is_never_transcribed_executes_nothing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(conversation_module, "TRANSCRIPT_WAIT_SECONDS", 0.2)
    model = FakeModel()
    model.on_audio_end = [[_reorder_call()], [_confirm_call()]]
    model.after_tools = [_readback(), _readback()]
    h = Harness(tmp_path, model)

    async def scenario(h: Harness) -> None:
        await _speak(h)
        await h.browser.until("pending_action")
        await _speak(h)
        await h.browser.until("turn_complete", 2)
        h.browser.send({"type": "end"})

    h.run(scenario)

    confirm = model.sent_of("tool_results")[1][0]
    assert (confirm.result["outcome"], confirm.result["reason"]) == (
        "not_confirmed",
        "no_reply_heard",
    )
    assert h.store.snapshot().workflow_runs == []


@pytest.mark.parametrize(
    ("reply", "outcome", "saved"),
    [
        ("Haan ji, theek hai.", "executed", 1),
        ("Yes, go ahead.", "executed", 1),
        ("Nahi, ruko.", "cancelled", 0),
        ("No, cancel it.", "cancelled", 0),
        ("Yes but make it fifty.", "not_confirmed", 0),  # a changed quantity is not a yes
        ("Haan, par 50 kar do.", "not_confirmed", 0),
        ("Maybe, I'm not sure.", "not_confirmed", 0),
    ],
)
def test_spoken_replies_to_a_reorder(tmp_path: Path, reply: str, outcome: str, saved: int) -> None:
    model = FakeModel()
    model.on_audio_end = [[_reorder_call()], [UserTranscript(reply, True), _confirm_call()]]
    model.after_tools = [_readback(), _readback()]
    h = Harness(tmp_path, model)

    async def scenario(h: Harness) -> None:
        await _speak(h)
        await h.browser.until("pending_action")
        await _speak(h)
        await h.browser.until("turn_complete", 2)
        h.browser.send({"type": "end"})

    h.run(scenario)

    assert model.sent_of("tool_results")[1][0].result["outcome"] == outcome
    assert len(h.store.snapshot().workflow_runs) == saved


def test_confirming_twice_saves_one_record(tmp_path: Path) -> None:
    # A spoken yes executes; a Confirm press arriving after it finds nothing pending.
    model = FakeModel()
    model.on_audio_end = [[_reorder_call()], [UserTranscript("yes", True), _confirm_call()]]
    model.after_tools = [_readback(), [AssistantTranscript("Done."), TurnComplete()]]
    h = Harness(tmp_path, model)

    async def scenario(h: Harness) -> None:
        await _speak(h)
        await h.browser.until("pending_action")
        await _speak(h)
        await h.browser.until("action_resolved")
        h.browser.send({"type": "confirm_action", "action_id": "ACT-1"})
        h.browser.send({"type": "confirm_action", "action_id": "ACT-1"})
        await h.browser.until("error", 2)
        h.browser.send({"type": "end"})

    h.run(scenario)

    assert [e["code"] for e in h.browser.of_type("error")] == ["action_not_pending"] * 2
    assert len(h.store.snapshot().workflow_runs) == 1


def test_a_second_reorder_for_the_same_product_is_refused(tmp_path: Path) -> None:
    model = FakeModel()
    model.on_text["reorder"] = [_reorder_call()]
    model.after_tools = [_readback(), [TurnComplete()], [TurnComplete()]]
    h = Harness(tmp_path, model)

    async def scenario(h: Harness) -> None:
        h.browser.send({"type": "text", "text": "reorder"})
        await h.browser.until("pending_action")
        h.browser.send({"type": "confirm_action", "action_id": "ACT-1"})
        await h.browser.until("action_resolved")
        h.browser.send({"type": "text", "text": "reorder"})
        await h.browser.until("tool", 2)
        h.browser.send({"type": "end"})

    h.run(scenario)

    second = model.sent_of("tool_results")[1][0].result
    assert second["outcome"] == "rejected"
    assert "already on record" in second["reasons"][0]
    assert len(h.store.snapshot().workflow_runs) == 1


def test_the_session_keeps_counts_in_memory_and_saves_no_words(tmp_path: Path) -> None:
    model = FakeModel()
    model.on_audio_end = [
        [
            UserTranscript("How many ceiling "),
            UserTranscript("fans do we have?", finished=True),
            ToolCalls((ToolCallRequest("c1", "check_product_stock", {"query": "ceiling fans"}),)),
        ]
    ]
    model.after_tools = [
        [
            AssistantAudio(b"\x00\x00" * 2400),
            AssistantTranscript("We have 84 "),
            AssistantTranscript("ceiling fans."),
            TurnComplete(),
        ]
    ]
    h = Harness(tmp_path, model)

    async def scenario(h: Harness) -> None:
        await _speak(h, b"\x01\x00" * 1600)
        await h.browser.until("turn_complete")
        h.browser.send({"type": "end"})

    h.run(scenario)

    # Nothing of the conversation is written: the store holds only the audit entries.
    saved = h.store.path.read_text(encoding="utf-8")
    assert "sessions" not in saved and "transcript" not in saved
    assert "How many ceiling" not in saved and "We have 84" not in saved
    session = h.toolbox.session_summary
    assert session is not None
    assert (session.id, session.end_reason) == ("S-1", "client_ended")
    assert "transcript" not in session.model_dump()
    assert [(t.name, t.outcome) for t in session.tool_calls] == [("check_product_stock", "found")]
    assert session.untranscribed_turns == []
    m = session.metrics
    assert (m.user_transcript_chars, m.assistant_transcript_chars) == (33, 24)
    assert (m.spoken_turns, m.audio_in_bytes, m.audio_out_bytes) == (1, 3200, 4800)
    assert (m.audio_in_seconds, m.audio_out_seconds) == (0.1, 0.1)
    assert (m.tool_calls, m.model_turns_completed) == (1, 1)
    lookup = model.sent_of("tool_results")[0][0].result
    assert lookup["product"]["id"] == "PRD-013" and lookup["product"]["available_qty"] == 84


def test_handoff_button_proposes_and_confirm_saves_the_package(tmp_path: Path) -> None:
    model = FakeModel()
    model.on_text["The customer wants a refund outside the policy"] = [
        AssistantTranscript("I can't approve that."),
        TurnComplete(),
    ]
    h = Harness(tmp_path, model)

    async def scenario(h: Harness) -> None:
        b = h.browser
        b.send({"type": "text", "text": "The customer wants a refund outside the policy"})
        await b.until("turn_complete")
        b.send({"type": "request_handoff"})
        card = await b.until("pending_action")
        assert card["action"]["kind"] == "handoff"
        assert "no one is notified" in card["action"]["readback"]
        b.send({"type": "confirm_action", "action_id": card["action"]["action_id"]})
        await b.until("action_resolved")
        b.send({"type": "request_handoff"})
        await b.until("error")
        b.send({"type": "end"})

    h.run(scenario)

    resolved = h.browser.of_type("action_resolved")[0]
    assert (resolved["outcome"], resolved["result"]["kind"]) == ("executed", "handoff")
    assert resolved["result"]["execution"] == "local-demo"
    assert "No supervisor or person was contacted" in " ".join(resolved["result"]["effects"])
    [handoff] = h.store.snapshot().handoffs
    # The user's words are not copied into the handoff (no transcript, no quoted intent).
    assert handoff.intent == "Not stated yet"
    assert handoff.delivery.status == "saved_locally"
    assert "refund outside the policy" not in h.store.path.read_text(encoding="utf-8")
    # One handoff per session: the second press is refused and nothing more is saved.
    assert h.browser.of_type("error")[0]["code"] == "handoff_refused"


def test_a_refused_notice_does_not_end_the_session(tmp_path: Path) -> None:
    model = FakeModel()
    model.on_text["add twenty coils"] = [_propose_call()]
    model.after_tools = [_readback()]

    async def refuse(text: str) -> None:
        raise RuntimeError("client content not accepted mid-session")

    model.send_notice = refuse  # type: ignore[method-assign]
    h = Harness(tmp_path, model)

    async def scenario(h: Harness) -> None:
        h.browser.send({"type": "text", "text": "add twenty coils"})
        await h.browser.until("pending_action")
        h.browser.send({"type": "confirm_action", "action_id": "ACT-1"})
        await h.browser.until("action_resolved")
        h.browser.send({"type": "end"})

    assert h.run(scenario) == "client_ended"
    assert len(h.store.snapshot().stock_adjustments) == 1
