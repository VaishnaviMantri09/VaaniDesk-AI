"""Cost and abuse limits: billed session caps (saved in the store) and wrong-passcode throttling."""

import base64
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from google.genai import types
from starlette.websockets import WebSocketDisconnect

from app.api.deps import PASSCODE_HEADER
from app.api.routes.voice import CLOSE_LIMIT_REACHED, get_model_factory
from app.core.config import Settings, get_settings
from app.main import create_app
from app.schemas.live import LiveLanguage
from app.services.demo_store import IST, DemoStore
from app.services.live.gemini import usage_summary
from app.services.live.model import ModelSession
from app.services.usage_limits import (
    MAX_FAILED_PASSCODES,
    PasscodeAttempts,
    client_address,
    reserve_live_session,
    session_caps_apply,
)

NOW = datetime(2026, 12, 7, 12, 0, tzinfo=IST)
SITE = "https://vaanidesk.example"
PASSCODE = "river-lotus-42"
LIVE_URL = "/api/v1/voice/live"


def _settings(tmp_path: Path, **overrides: Any) -> Settings:
    values: dict[str, Any] = {
        "environment": "production",
        "cors_allowed_origins": SITE,
        "demo_passcode": PASSCODE,
        "live_voice_enabled": True,
        "live_voice_mode": "gemini",
        "google_cloud_project": "demo-project",
        "live_voice_max_sessions_per_hour": 2,
        "live_voice_max_sessions_per_day": 3,
        "demo_store_path": tmp_path / "demo" / "store.json",
        **overrides,
    }
    return Settings(_env_file=None, **values)


def _client(settings: Settings, client: tuple[str, int] = ("203.0.113.9", 50000)) -> TestClient:
    app = create_app(settings)
    app.dependency_overrides[get_settings] = lambda: settings
    return TestClient(app, client=client)


def _subprotocols(passcode: str) -> list[str]:
    encoded = base64.urlsafe_b64encode(passcode.encode()).decode().rstrip("=")
    return ["vaanidesk", f"passcode.{encoded}"]


# --- Billed session caps ---


def test_caps_apply_to_gemini_sessions_only_and_are_off_by_default(tmp_path: Path) -> None:
    assert session_caps_apply(_settings(tmp_path))
    assert not session_caps_apply(_settings(tmp_path, live_voice_mode="offline"))
    assert not session_caps_apply(Settings(_env_file=None, live_voice_mode="gemini"))
    blank = Settings(
        _env_file=None, live_voice_max_sessions_per_hour="", live_voice_max_sessions_per_day=" "
    )
    assert blank.live_voice_max_sessions_per_hour is None
    assert blank.live_voice_max_sessions_per_day is None


def test_hourly_cap_and_when_a_slot_frees(tmp_path: Path) -> None:
    settings = _settings(tmp_path)
    store = DemoStore(settings.demo_store_path)
    assert reserve_live_session(store, settings, NOW) is None
    assert reserve_live_session(store, settings, NOW + timedelta(minutes=10)) is None

    limit = reserve_live_session(store, settings, NOW + timedelta(minutes=20))
    assert limit is not None
    assert limit.period == "hour"
    assert limit.retry_at == NOW + timedelta(hours=1)
    assert "2 Gemini voice sessions per hour" in limit.message
    assert "about 40 minutes" in limit.message
    # A refused session is not counted, and the hour rolls.
    assert len(store.snapshot().live_session_starts) == 2
    assert reserve_live_session(store, settings, NOW + timedelta(minutes=61)) is None


def test_daily_cap_survives_a_restart_and_old_starts_are_dropped(tmp_path: Path) -> None:
    settings = _settings(tmp_path)
    for hours in (0, 2, 4):
        assert (
            reserve_live_session(
                DemoStore(settings.demo_store_path), settings, NOW + timedelta(hours=hours)
            )
            is None
        )
    # A new process (a fresh store object on the same file) still sees the three starts.
    restarted = DemoStore(settings.demo_store_path)
    limit = reserve_live_session(restarted, settings, NOW + timedelta(hours=6))
    assert limit is not None
    assert limit.period == "day"
    assert limit.retry_at == NOW + timedelta(hours=24)
    assert "about 18 hours" in limit.message

    assert reserve_live_session(restarted, settings, NOW + timedelta(hours=24, minutes=1)) is None
    starts = restarted.snapshot().live_session_starts
    assert NOW not in starts  # older than 24 hours: dropped
    assert len(starts) == 3


def test_uncapped_settings_never_write_the_store(tmp_path: Path) -> None:
    settings = _settings(
        tmp_path, live_voice_max_sessions_per_hour=None, live_voice_max_sessions_per_day=None
    )
    assert reserve_live_session(DemoStore(settings.demo_store_path), settings, NOW) is None
    assert not settings.demo_store_path.exists()


def _recording_factory(opened: list[str]) -> Any:
    @asynccontextmanager
    async def factory(settings: Settings, language: LiveLanguage) -> AsyncIterator[ModelSession]:
        from app.services.live.offline import OfflineModelSession

        opened.append(language)
        yield OfflineModelSession()

    return factory


def test_live_socket_refuses_past_the_cap_before_gemini_opens(tmp_path: Path) -> None:
    settings = _settings(tmp_path, live_voice_max_sessions_per_hour=1)
    opened: list[str] = []
    url = LIVE_URL + "?accept_billing=gemini"
    with _client(settings) as client:
        client.app.dependency_overrides[get_model_factory] = lambda: _recording_factory(opened)  # type: ignore[attr-defined]
        with client.websocket_connect(
            url, headers={"origin": SITE}, subprotocols=_subprotocols(PASSCODE)
        ) as ws:
            assert ws.receive_json()["type"] == "ready"
            ws.send_json({"type": "end"})
        with client.websocket_connect(
            url, headers={"origin": SITE}, subprotocols=_subprotocols(PASSCODE)
        ) as ws:
            error = ws.receive_json()
            with pytest.raises(WebSocketDisconnect) as closed:
                ws.receive_json()

    assert error["code"] == "limit_reached"
    assert "allows 1 Gemini voice session per hour" in error["message"]
    assert closed.value.code == CLOSE_LIMIT_REACHED
    assert opened == ["en-IN"]  # the refused session never reached the model


# --- Wrong passcodes ---


def test_passcode_attempts_block_and_expire() -> None:
    now = [1000.0]
    attempts = PasscodeAttempts(limit=3, window_seconds=60, clock=lambda: now[0])
    for _ in range(2):
        attempts.record_failure("a")
    assert attempts.retry_after("a") is None
    attempts.record_failure("a")
    assert attempts.retry_after("a") == 60
    assert attempts.retry_after("b") is None  # other clients are unaffected
    now[0] += 59.5
    assert attempts.retry_after("a") == 1
    now[0] += 1
    assert attempts.retry_after("a") is None


def test_client_address_uses_the_last_forwarded_entry_only_when_deployed(tmp_path: Path) -> None:
    deployed = _settings(tmp_path)
    forged = {"x-forwarded-for": "198.51.100.1, 203.0.113.50"}
    assert client_address(deployed, forged, "169.254.1.1") == "203.0.113.50"
    assert client_address(deployed, {}, "169.254.1.1") == "169.254.1.1"
    local = _settings(tmp_path, environment="local")
    assert client_address(local, forged, "127.0.0.1") == "127.0.0.1"


def test_too_many_wrong_passcodes_are_refused_even_with_the_right_one(tmp_path: Path) -> None:
    client = _client(_settings(tmp_path))
    me = {"x-forwarded-for": "203.0.113.50"}
    # Missing passcodes are not guesses.
    for _ in range(MAX_FAILED_PASSCODES + 2):
        assert client.get("/api/v1/access", headers=me).status_code == 200
    for _ in range(MAX_FAILED_PASSCODES):
        wrong = client.get("/api/v1/access", headers={**me, PASSCODE_HEADER: "guess"})
        assert wrong.json() == {"passcode_required": True, "granted": False}

    throttled = client.get("/api/v1/access", headers={**me, PASSCODE_HEADER: PASSCODE})
    assert throttled.status_code == 429
    assert throttled.json()["detail"] == "Too many wrong passcodes. Try again in 10 minutes."
    assert int(throttled.headers["retry-after"]) > 0
    data = client.get("/api/v1/dispatches", headers={**me, PASSCODE_HEADER: PASSCODE})
    assert data.status_code == 429
    with (
        pytest.raises(WebSocketDisconnect),
        client.websocket_connect(
            LIVE_URL + "?accept_billing=gemini",
            headers={"origin": SITE, **me},
            subprotocols=_subprotocols(PASSCODE),
        ),
    ):
        pass

    # Another caller (and a forged X-Forwarded-For entry in front of it) is not affected.
    other = {"x-forwarded-for": "203.0.113.50, 198.51.100.7", PASSCODE_HEADER: PASSCODE}
    assert client.get("/api/v1/access", headers=other).json()["granted"] is True


def test_wrong_passcodes_on_data_routes_count_too(tmp_path: Path) -> None:
    client = _client(_settings(tmp_path))
    headers = {"x-forwarded-for": "203.0.113.60", PASSCODE_HEADER: "guess"}
    for _ in range(MAX_FAILED_PASSCODES):
        assert client.get("/api/v1/dispatches", headers=headers).status_code == 401
    assert client.get("/api/v1/dispatches", headers=headers).status_code == 429


def test_local_development_is_never_throttled(tmp_path: Path) -> None:
    settings = _settings(
        tmp_path, environment="local", cors_allowed_origins="http://localhost:3000"
    )
    client = _client(settings, client=("127.0.0.1", 50000))
    for _ in range(MAX_FAILED_PASSCODES + 1):
        response = client.get("/api/v1/access", headers={PASSCODE_HEADER: "anything"})
        assert response.json() == {"passcode_required": False, "granted": True}


# --- Gemini usage logging ---


def test_usage_summary_has_counts_only() -> None:
    usage = types.UsageMetadata(
        prompt_token_count=1200,
        response_token_count=150,
        total_token_count=1350,
        prompt_tokens_details=[
            types.ModalityTokenCount(modality=types.MediaModality.TEXT, token_count=1000),
            types.ModalityTokenCount(modality=types.MediaModality.AUDIO, token_count=200),
        ],
        response_tokens_details=[
            types.ModalityTokenCount(modality=types.MediaModality.AUDIO, token_count=150)
        ],
    )
    assert usage_summary(usage) == (
        "prompt 1200 (text 1000, audio 200), cached 0, response 150 (audio 150), thoughts 0, "
        "tool prompt 0, total 1350"
    )
