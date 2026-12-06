"""Human handoff: proposal, confirmation, the saved package, and honest delivery labels."""

import json
import threading
import urllib.error
from collections.abc import Iterator
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from typing import Any, ClassVar

import pytest
from pydantic import ValidationError

from app.core.config import Settings
from app.services.assistant_tools import AssistantToolbox
from app.services.demo_store import DemoStore
from app.services.integrations import (
    LocalHandoffQueue,
    WebhookHandoffDestination,
    handoff_destination,
)


def _toolbox(tmp_path: Path, destination: Any = None) -> AssistantToolbox:
    return AssistantToolbox(
        DemoStore(tmp_path / "store.json"),
        "S-1",
        new_action_id=lambda: "ACT-1",
        handoff_destination=destination,
    )


def _say(toolbox: AssistantToolbox, text: str) -> None:
    toolbox.begin_user_turn(spoken=True)
    toolbox.add_user_transcript(text)


def _propose_and_confirm(toolbox: AssistantToolbox) -> dict[str, Any]:
    _say(toolbox, "Mujhe supervisor se baat karni hai, customer refund maang raha hai")
    toolbox.add_assistant_transcript("I can hand this to a supervisor.")
    proposal = toolbox.call_tool(
        "propose_handoff", {"reason": "refund outside policy", "urgency": "urgent"}
    )
    assert proposal["outcome"] == "needs_confirmation"
    assert proposal["kind"] == "handoff"
    _say(toolbox, "haan")
    return toolbox.call_tool("confirm_pending_action", {"action_id": "ACT-1"})


def test_local_handoff_is_saved_without_the_conversation_and_says_nobody_was_contacted(
    tmp_path: Path,
) -> None:
    toolbox = _toolbox(tmp_path)
    result = _propose_and_confirm(toolbox)

    assert (result["outcome"], result["kind"], result["execution"]) == (
        "executed",
        "handoff",
        "local-demo",
    )
    assert "No supervisor or person was contacted" in result["effects"][1]
    [handoff] = toolbox._store.snapshot().handoffs
    assert (handoff.id, handoff.reason, handoff.urgency) == (
        "HO-0001",
        "refund outside policy",
        "urgent",
    )
    # The user's words are not copied into the record: no transcript, and with no intent from
    # the model the intent says so instead of quoting the user.
    assert handoff.intent == "Not stated yet"
    saved = toolbox._store.path.read_text(encoding="utf-8")
    assert "transcript" not in saved
    assert "Mujhe supervisor" not in saved
    assert "hand this to a supervisor" not in saved
    assert (handoff.delivery.destination, handoff.delivery.status) == (
        "local_queue",
        "saved_locally",
    )


def test_a_handoff_needs_a_clear_yes(tmp_path: Path) -> None:
    toolbox = _toolbox(tmp_path)
    toolbox.call_tool("propose_handoff", {"reason": "angry customer"})
    _say(toolbox, "hmm, maybe later")
    assert toolbox.call_tool("confirm_pending_action", {"action_id": "ACT-1"})["outcome"] == (
        "not_confirmed"
    )
    _say(toolbox, "nahi")
    assert toolbox.call_tool("confirm_pending_action", {"action_id": "ACT-1"})["outcome"] == (
        "cancelled"
    )
    assert toolbox._store.snapshot().handoffs == []


def test_one_handoff_per_session(tmp_path: Path) -> None:
    toolbox = _toolbox(tmp_path)
    _propose_and_confirm(toolbox)
    again = toolbox.call_tool("propose_handoff", {"reason": "again"})
    assert again["outcome"] == "rejected"
    assert len(toolbox._store.snapshot().handoffs) == 1


def test_a_handoff_carries_an_action_that_was_awaiting_confirmation(tmp_path: Path) -> None:
    ids = iter(["ACT-1", "ACT-2"])
    toolbox = AssistantToolbox(
        DemoStore(tmp_path / "store.json"), "S-1", new_action_id=lambda: next(ids)
    )
    toolbox.call_tool(
        "propose_workflow",
        {"workflow": "reorder_request", "product": "exhaust fan", "quantity": 100},
    )
    proposal = toolbox.call_tool("propose_handoff", {"reason": "needs manager approval"})
    assert proposal["replaces_action_id"] == "ACT-1"
    details = proposal["details"]
    assert isinstance(details, dict)
    assert "Raise a reorder request for 100 pieces" in details["pending_action"]


class _Recorder(BaseHTTPRequestHandler):
    received: ClassVar[list[dict[str, Any]]] = []
    status: ClassVar[int] = 200

    def do_POST(self) -> None:
        length = int(self.headers["Content-Length"])
        _Recorder.received.append(json.loads(self.rfile.read(length)))
        self.send_response(_Recorder.status)
        self.end_headers()

    def log_message(self, *args: object) -> None:
        pass


@pytest.fixture
def local_webhook() -> Iterator[str]:
    _Recorder.received = []
    _Recorder.status = 200
    server = HTTPServer(("127.0.0.1", 0), _Recorder)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    yield f"http://127.0.0.1:{server.server_port}/hook"
    server.shutdown()


def test_webhook_handoff_is_delivered_once_and_labelled(tmp_path: Path, local_webhook: str) -> None:
    toolbox = _toolbox(tmp_path, WebhookHandoffDestination(local_webhook))
    result = _propose_and_confirm(toolbox)

    assert result["execution"] == "webhook"
    assert "accepted it (HTTP 200)" in result["effects"][1]
    assert "depends on that destination" in result["effects"][1]
    [payload] = _Recorder.received
    assert (payload["type"], payload["demo"], payload["handoff_id"]) == (
        "vaanidesk.handoff",
        True,
        "HO-0001",
    )
    assert "transcript" not in payload
    assert "Mujhe supervisor" not in str(payload)
    [handoff] = toolbox._store.snapshot().handoffs
    assert handoff.delivery.status == "delivered"
    events = [e.event for e in toolbox._store.snapshot().audit]
    assert events[-3:] == ["action_executed", "handoff_delivery", "tool_call"]


def test_webhook_refusal_is_reported_not_retried(tmp_path: Path, local_webhook: str) -> None:
    _Recorder.status = 500
    toolbox = _toolbox(tmp_path, WebhookHandoffDestination(local_webhook))
    result = _propose_and_confirm(toolbox)

    assert result["execution"] == "local-demo"
    assert "HTTP 500" in result["effects"][1]
    assert len(_Recorder.received) == 1  # no retry
    assert toolbox._store.snapshot().handoffs[0].delivery.status == "failed"


def test_unreachable_webhook_keeps_the_local_record(tmp_path: Path) -> None:
    def unreachable(*args: object, **kwargs: object) -> Any:
        raise urllib.error.URLError("refused")

    toolbox = _toolbox(tmp_path, WebhookHandoffDestination("https://x.invalid", opener=unreachable))
    result = _propose_and_confirm(toolbox)

    assert result["outcome"] == "executed" and result["execution"] == "local-demo"
    assert "could not be reached" in result["effects"][1]
    assert toolbox._store.snapshot().handoffs[0].delivery.status == "failed"


def test_destination_follows_settings() -> None:
    assert isinstance(handoff_destination(Settings(_env_file=None)), LocalHandoffQueue)
    configured = Settings(_env_file=None, handoff_webhook_url="https://hooks.example/abc")
    assert isinstance(handoff_destination(configured), WebhookHandoffDestination)
    assert "abc" not in repr(configured)  # a token in the URL is never shown
    assert Settings(_env_file=None, handoff_webhook_url="  ").handoff_webhook_url is None


@pytest.mark.parametrize(
    "url", ["http://hooks.example/abc", "ftp://x", "not a url", "http://192.168.1.5/hook"]
)
def test_webhook_must_be_https_unless_local(url: str) -> None:
    with pytest.raises(ValidationError) as caught:
        Settings(_env_file=None, handoff_webhook_url=url)
    assert "abc" not in str(caught.value)
