"""WS /api/v1/voice/live: the guards in front of a session, and one offline session end to end."""

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from starlette.testclient import WebSocketTestSession
from starlette.websockets import WebSocketDisconnect

from app.api.routes.voice import (
    CLOSE_BAD_REQUEST,
    CLOSE_BILLING_NOT_ACCEPTED,
    CLOSE_BUSY,
    CLOSE_DISABLED,
    CLOSE_MODEL_UNAVAILABLE,
    get_model_factory,
    is_loopback,
)
from app.core.config import Settings, get_settings
from app.main import create_app
from app.schemas.live import LiveLanguage
from app.services.demo_store import DemoStore
from app.services.live.model import ModelSession, ModelUnavailable

URL = "/api/v1/voice/live"
ORIGIN = {"origin": "http://localhost:3000"}
LOCAL = ("127.0.0.1", 50000)


def _settings(tmp_path: Path, **overrides: Any) -> Settings:
    values: dict[str, Any] = {
        "environment": "test",
        "live_voice_enabled": True,
        "live_voice_mode": "offline",
        "demo_store_path": tmp_path / "demo" / "store.json",
        **overrides,
    }
    return Settings(_env_file=None, **values)


def _client(settings: Settings, client: tuple[str, int] = LOCAL) -> TestClient:
    app = create_app(settings)
    app.dependency_overrides[get_settings] = lambda: settings
    return TestClient(app, client=client)


def _until(ws: WebSocketTestSession, kind: str) -> dict[str, Any]:
    while True:
        message: dict[str, Any] = ws.receive_json()
        if message["type"] == kind:
            return message


def _closed_with(ws: WebSocketTestSession) -> int:
    with pytest.raises(WebSocketDisconnect) as caught:
        ws.receive_json()
    return caught.value.code


# --- Guards ---


@pytest.mark.parametrize(
    "headers",
    [{}, {"origin": "https://evil.example"}, {"origin": "http://localhost:3001"}],
)
def test_unknown_origins_are_refused(tmp_path: Path, headers: dict[str, str]) -> None:
    with (
        _client(_settings(tmp_path)) as client,
        pytest.raises(WebSocketDisconnect),
        client.websocket_connect(URL, headers=headers),
    ):
        pass


def test_connections_from_other_computers_are_refused(tmp_path: Path) -> None:
    with (
        _client(_settings(tmp_path), client=("192.168.1.20", 50000)) as client,
        pytest.raises(WebSocketDisconnect),
        client.websocket_connect(URL, headers=ORIGIN),
    ):
        pass


@pytest.mark.parametrize(
    ("host", "expected"),
    [("127.0.0.1", True), ("::1", True), ("10.0.0.5", False), ("testclient", False), (None, False)],
)
def test_is_loopback(host: str | None, expected: bool) -> None:
    assert is_loopback(host) is expected


def test_disabled_by_default(tmp_path: Path) -> None:
    settings = Settings(_env_file=None, environment="test", demo_store_path=tmp_path / "s.json")
    assert settings.live_voice_enabled is False

    with _client(settings) as client, client.websocket_connect(URL, headers=ORIGIN) as ws:
        error = ws.receive_json()
        code = _closed_with(ws)

    assert error["code"] == "disabled"
    assert "LIVE_VOICE_ENABLED=true" in error["message"]
    assert code == CLOSE_DISABLED
    assert not (tmp_path / "s.json").exists()


def test_one_session_at_a_time(tmp_path: Path) -> None:
    with _client(_settings(tmp_path)) as client:
        with client.websocket_connect(URL, headers=ORIGIN) as first:
            assert first.receive_json()["type"] == "ready"
            with client.websocket_connect(URL, headers=ORIGIN) as second:
                assert second.receive_json()["code"] == "busy"
                assert _closed_with(second) == CLOSE_BUSY
            first.send_json({"type": "end"})
            _until(first, "ended")

        with client.websocket_connect(URL, headers=ORIGIN) as again:
            assert again.receive_json()["type"] == "ready"


def test_model_unavailable_is_reported(tmp_path: Path) -> None:
    settings = _settings(tmp_path)

    @asynccontextmanager
    async def failing(_: Settings, __: LiveLanguage) -> AsyncIterator[ModelSession]:
        raise ModelUnavailable("GOOGLE_CLOUD_PROJECT is not set in backend/.env.")
        yield  # pragma: no cover

    with _client(settings) as client:
        client.app.dependency_overrides[get_model_factory] = lambda: failing  # type: ignore[attr-defined]
        with client.websocket_connect(URL, headers=ORIGIN) as ws:
            error = ws.receive_json()
            code = _closed_with(ws)

    assert error == {
        "type": "error",
        "code": "model_unavailable",
        "message": "GOOGLE_CLOUD_PROJECT is not set in backend/.env.",
    }
    assert code == CLOSE_MODEL_UNAVAILABLE


# --- Gemini mode: billed, so the browser must accept billing first ---


def _recording_factory(opened: list[str], languages: list[str] | None = None) -> Any:
    """A stand-in for the Gemini opener: records each open (and its reply language) and runs
    the offline model."""

    @asynccontextmanager
    async def factory(settings: Settings, language: LiveLanguage) -> AsyncIterator[ModelSession]:
        from app.services.live.offline import OfflineModelSession

        opened.append(settings.live_voice_mode)
        if languages is not None:
            languages.append(language)
        yield OfflineModelSession()

    return factory


@pytest.mark.parametrize("query", ["", "?accept_billing=1", "?accept_billing=offline", "?x=gemini"])
def test_gemini_mode_refuses_without_billing_accepted(tmp_path: Path, query: str) -> None:
    settings = _settings(tmp_path, live_voice_mode="gemini", google_cloud_project="demo-project")
    opened: list[str] = []

    with _client(settings) as client:
        client.app.dependency_overrides[get_model_factory] = lambda: _recording_factory(opened)  # type: ignore[attr-defined]
        with client.websocket_connect(URL + query, headers=ORIGIN) as ws:
            error = ws.receive_json()
            code = _closed_with(ws)

    assert error["type"] == "error"
    assert error["code"] == "billing_not_accepted"
    assert "Nothing was sent to Gemini" in error["message"]
    assert code == CLOSE_BILLING_NOT_ACCEPTED
    assert opened == []  # the model was never opened
    assert not settings.demo_store_path.exists()  # not even a session audit entry


def test_gemini_mode_opens_once_billing_is_accepted(tmp_path: Path) -> None:
    settings = _settings(tmp_path, live_voice_mode="gemini", google_cloud_project="demo-project")
    opened: list[str] = []

    with _client(settings) as client:
        client.app.dependency_overrides[get_model_factory] = lambda: _recording_factory(opened)  # type: ignore[attr-defined]
        with client.websocket_connect(URL + "?accept_billing=gemini", headers=ORIGIN) as ws:
            ready = ws.receive_json()
            ws.send_json({"type": "end"})
            ended = _until(ws, "ended")

    assert ready["type"] == "ready"
    assert ready["mode"] == "gemini"
    assert ended["reason"] == "client_ended"
    assert opened == ["gemini"]


@pytest.mark.parametrize("mode", ["offline", "fake_audio"])
def test_free_modes_need_no_billing_acceptance(tmp_path: Path, mode: str) -> None:
    settings = _settings(tmp_path, live_voice_mode=mode)

    with _client(settings) as client, client.websocket_connect(URL, headers=ORIGIN) as ws:
        ready = ws.receive_json()
        ws.send_json({"type": "end"})
        _until(ws, "ended")

    assert ready["type"] == "ready"
    assert ready["mode"] == mode


@pytest.mark.parametrize(
    ("query", "expected"),
    [("", "en-IN"), ("&language=mr-IN", "mr-IN"), ("&language=hi-IN", "hi-IN")],
)
def test_the_chosen_language_opens_the_model_and_is_reported(
    tmp_path: Path, query: str, expected: str
) -> None:
    settings = _settings(tmp_path, live_voice_mode="gemini", google_cloud_project="demo-project")
    opened: list[str] = []
    languages: list[str] = []

    with _client(settings) as client:
        client.app.dependency_overrides[get_model_factory] = lambda: _recording_factory(  # type: ignore[attr-defined]
            opened, languages
        )
        with client.websocket_connect(f"{URL}?accept_billing=gemini{query}", headers=ORIGIN) as ws:
            ready = ws.receive_json()
            ws.send_json({"type": "end"})
            _until(ws, "ended")

    assert ready["language"] == expected
    assert languages == [expected]
    audit = DemoStore(settings.demo_store_path).snapshot().audit
    assert audit[0].summary == f"live voice session (gemini, {expected})"


@pytest.mark.parametrize("language", ["fr-FR", "mr", "en-in", "MR-IN"])
def test_an_unsupported_language_is_refused_before_the_model_opens(
    tmp_path: Path, language: str
) -> None:
    settings = _settings(tmp_path, live_voice_mode="gemini", google_cloud_project="demo-project")
    opened: list[str] = []

    with _client(settings) as client:
        client.app.dependency_overrides[get_model_factory] = lambda: _recording_factory(opened)  # type: ignore[attr-defined]
        url = f"{URL}?accept_billing=gemini&language={language}"
        with client.websocket_connect(url, headers=ORIGIN) as ws:
            error = ws.receive_json()
            code = _closed_with(ws)

    assert error["code"] == "invalid_message"
    assert "Marathi, Hindi or English" in error["message"]
    assert code == CLOSE_BAD_REQUEST
    assert opened == []
    assert not settings.demo_store_path.exists()


def test_billing_refusal_comes_before_the_busy_check(tmp_path: Path) -> None:
    """A refused Gemini request never takes the one-session slot."""
    settings = _settings(tmp_path, live_voice_mode="gemini", google_cloud_project="demo-project")
    opened: list[str] = []

    with _client(settings) as client:
        client.app.dependency_overrides[get_model_factory] = lambda: _recording_factory(opened)  # type: ignore[attr-defined]
        with client.websocket_connect(URL, headers=ORIGIN) as refused:
            assert refused.receive_json()["code"] == "billing_not_accepted"
            assert _closed_with(refused) == CLOSE_BILLING_NOT_ACCEPTED
        with client.websocket_connect(URL + "?accept_billing=gemini", headers=ORIGIN) as ws:
            assert ws.receive_json()["type"] == "ready"
            ws.send_json({"type": "end"})
            _until(ws, "ended")

    assert opened == ["gemini"]


# --- An offline session end to end ---


def test_offline_session_with_spoken_style_confirmation(tmp_path: Path) -> None:
    settings = _settings(tmp_path)
    with _client(settings) as client, client.websocket_connect(URL, headers=ORIGIN) as ws:
        ready = ws.receive_json()
        ws.send_json({"type": "text", "text": "check PRD-002"})
        stock = _until(ws, "tool")
        ws.send_json({"type": "text", "text": "received 20 coils of PRD-002, supplier delivery"})
        card = _until(ws, "pending_action")
        _until(ws, "turn_complete")
        ws.send_json({"type": "text", "text": "yes"})
        resolved = _until(ws, "action_resolved")
        reply = _until(ws, "transcript")
        ws.send_json({"type": "end"})
        ended = _until(ws, "ended")

    assert ready["mode"] == "offline" and ready["accepts"] == ["text"]
    assert {k: stock[k] for k in ("type", "name", "outcome")} == {
        "type": "tool",
        "name": "check_product_stock",
        "outcome": "found",
    }
    assert stock["result"]["product"]["id"] == "PRD-002"  # the lookup's result, shown on the page
    assert card["action"]["details"]["resulting_qty"] == 84
    assert resolved["outcome"] == "executed"
    assert reply["text"].startswith("Done.")
    assert ended["reason"] == "client_ended"

    state = DemoStore(settings.demo_store_path).snapshot()
    assert [r.resulting_qty for r in state.stock_adjustments] == [84]
    assert (settings.demo_store_path.parent / ".gitignore").exists()


def test_disconnecting_cancels_the_pending_action(tmp_path: Path) -> None:
    settings = _settings(tmp_path)
    with _client(settings) as client, client.websocket_connect(URL, headers=ORIGIN) as ws:
        ws.receive_json()
        ws.send_json({"type": "text", "text": "reorder 100 coils of PRD-003"})
        _until(ws, "pending_action")
        _until(ws, "turn_complete")
    # The test client finishes the server side of a closed socket when it shuts down.

    state = DemoStore(settings.demo_store_path).snapshot()

    assert state.workflow_runs == []
    events = [a.event for a in state.audit]
    assert "action_cancelled" in events
    assert events[-1] == "session_ended"


def test_offline_reorder_handoff_and_records_end_to_end(tmp_path: Path) -> None:
    # The demo journey without Gemini: lookup, reorder with a yes, handoff, then inspect it all.
    settings = _settings(tmp_path)
    with _client(settings) as client:
        with client.websocket_connect(URL, headers=ORIGIN) as ws:
            ws.receive_json()
            ws.send_json({"type": "text", "text": "How many exhaust fans do we have?"})
            stock = _until(ws, "tool")
            ws.send_json({"type": "text", "text": "reorder 100 pieces of exhaust fan"})
            card = _until(ws, "pending_action")
            _until(ws, "turn_complete")
            ws.send_json({"type": "text", "text": "haan, kar do"})
            executed = _until(ws, "action_resolved")
            ws.send_json(
                {"type": "text", "text": "I want to talk to a person because the supplier is late"}
            )
            handoff = _until(ws, "pending_action")
            _until(ws, "turn_complete")
            ws.send_json({"type": "confirm_action", "action_id": handoff["action"]["action_id"]})
            handed = _until(ws, "action_resolved")
            ws.send_json({"type": "end"})
            _until(ws, "ended")
        records = client.get("/api/v1/demo/records", headers=ORIGIN).json()

    assert stock["outcome"] == "found"
    assert card["action"]["readback"].startswith(
        "Raise a reorder request for 100 pieces of Exhaust fan 150 mm (FN-EXH-150)."
    )
    assert executed["result"]["record_id"] == "WF-0001"
    assert handoff["action"]["details"]["reason"] == "the supplier is late"
    assert handed["result"]["kind"] == "handoff"

    # The conversation is not recorded: no sessions list, no transcript on the handoff, and the
    # question asked never reaches the store file.
    assert "sessions" not in records
    assert [r["id"] for r in records["workflow_runs"]] == ["WF-0001"]
    assert records["workflow_runs"][0]["confirmation_text"] == "haan, kar do"
    assert records["handoffs"][0]["delivery"]["status"] == "saved_locally"
    assert "transcript" not in records["handoffs"][0]
    saved = settings.demo_store_path.read_text(encoding="utf-8")
    assert "How many exhaust fans" not in saved and "transcript" not in saved
