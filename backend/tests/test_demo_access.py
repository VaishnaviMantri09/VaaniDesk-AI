"""Who may use the demo data and live voice: this computer locally, the passcode when deployed."""

import base64
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from app.api.deps import (
    PASSCODE_HEADER,
    access_granted,
    passcode_from_subprotocols,
    passcode_matches,
)
from app.core.config import Settings, get_settings
from app.main import create_app

LOCAL = ("127.0.0.1", 50000)
REMOTE = ("203.0.113.9", 50000)
LOCAL_ORIGIN = "http://localhost:3000"
SITE = "https://vaanidesk.example"
PASSCODE = "river-lotus-42"
LIVE_URL = "/api/v1/voice/live"


def _settings(tmp_path: Path, **overrides: Any) -> Settings:
    values: dict[str, Any] = {
        "environment": "production",
        "cors_allowed_origins": SITE,
        "demo_passcode": PASSCODE,
        "live_voice_enabled": True,
        "live_voice_mode": "offline",
        "demo_store_path": tmp_path / "demo" / "store.json",
        **overrides,
    }
    return Settings(_env_file=None, **values)


def _client(settings: Settings, client: tuple[str, int] = REMOTE) -> TestClient:
    app = create_app(settings)
    app.dependency_overrides[get_settings] = lambda: settings
    return TestClient(app, client=client)


def _subprotocols(passcode: str) -> list[str]:
    encoded = base64.urlsafe_b64encode(passcode.encode()).decode().rstrip("=")
    return ["vaanidesk", f"passcode.{encoded}"]


# --- The rules ---


def test_passcode_is_trimmed_and_blank_means_unset() -> None:
    settings = Settings(_env_file=None, demo_passcode=f"  {PASSCODE}\n")
    assert settings.demo_passcode is not None
    assert settings.demo_passcode.get_secret_value() == PASSCODE
    assert Settings(_env_file=None, demo_passcode="  ").demo_passcode is None


def test_passcode_matching(tmp_path: Path) -> None:
    settings = _settings(tmp_path)
    assert passcode_matches(settings, PASSCODE)
    assert passcode_matches(settings, f" {PASSCODE} ")
    assert not passcode_matches(settings, "wrong")
    assert not passcode_matches(settings, None)
    assert not passcode_matches(_settings(tmp_path, demo_passcode=None), PASSCODE)


def test_locally_only_this_computer_counts_and_the_passcode_is_ignored(tmp_path: Path) -> None:
    settings = _settings(tmp_path, environment="local")
    assert access_granted(settings, "127.0.0.1", None)
    assert not access_granted(settings, "203.0.113.9", PASSCODE)


def test_deployed_only_the_passcode_counts(tmp_path: Path) -> None:
    settings = _settings(tmp_path)
    assert access_granted(settings, "203.0.113.9", PASSCODE)
    assert not access_granted(settings, "127.0.0.1", None)


@pytest.mark.parametrize(
    ("offered", "expected"),
    [
        (_subprotocols(PASSCODE), PASSCODE),
        (_subprotocols("पासकोड ✓"), "पासकोड ✓"),
        (["vaanidesk"], None),
        ([], None),
        (["vaanidesk", "passcode.%%%"], None),
    ],
)
def test_passcode_from_subprotocols(offered: list[str], expected: str | None) -> None:
    assert passcode_from_subprotocols(offered) == expected


# --- HTTP routes ---


def test_deployed_routes_need_the_passcode(tmp_path: Path) -> None:
    client = _client(_settings(tmp_path))
    origin = {"origin": SITE}

    missing = client.get("/api/v1/dispatches", headers=origin)
    assert missing.status_code == 401
    assert missing.json()["detail"] == "Enter the demo passcode to use VaaniDesk."
    assert missing.headers["www-authenticate"] == "VaaniDesk-Passcode"
    # The browser can read the refusal (CORS headers are on error responses too).
    assert missing.headers["access-control-allow-origin"] == SITE

    wrong = client.get("/api/v1/dispatches", headers={**origin, PASSCODE_HEADER: "nope"})
    assert wrong.status_code == 401

    right = client.get("/api/v1/dispatches", headers={**origin, PASSCODE_HEADER: PASSCODE})
    assert right.status_code == 200
    assert right.json() == []


def test_deployed_routes_still_refuse_other_sites(tmp_path: Path) -> None:
    client = _client(_settings(tmp_path))
    headers = {"origin": "https://evil.example", PASSCODE_HEADER: PASSCODE}
    assert client.get("/api/v1/dispatches", headers=headers).status_code == 403


def test_deployed_without_a_passcode_refuses_everyone(tmp_path: Path) -> None:
    client = _client(_settings(tmp_path, demo_passcode=None), client=LOCAL)
    response = client.get("/api/v1/dispatches", headers={PASSCODE_HEADER: PASSCODE})
    assert response.status_code == 403


def test_preflight_allows_the_passcode_header(tmp_path: Path) -> None:
    client = _client(_settings(tmp_path))
    response = client.options(
        "/api/v1/dispatches",
        headers={
            "origin": SITE,
            "access-control-request-method": "POST",
            "access-control-request-headers": "content-type,x-vaanidesk-passcode",
        },
    )
    assert response.status_code == 200
    assert "x-vaanidesk-passcode" in response.headers["access-control-allow-headers"].lower()


def test_local_routes_are_unchanged(tmp_path: Path) -> None:
    settings = _settings(tmp_path, environment="local", cors_allowed_origins=LOCAL_ORIGIN)
    assert _client(settings, client=LOCAL).get("/api/v1/dispatches").status_code == 200
    remote = _client(settings, client=REMOTE)
    response = remote.get("/api/v1/dispatches", headers={PASSCODE_HEADER: PASSCODE})
    assert response.status_code == 403
    assert response.json()["detail"] == "The demo data is available on this computer only."


# --- GET /api/v1/access ---


def test_access_endpoint_locally(tmp_path: Path) -> None:
    settings = _settings(tmp_path, environment="local", cors_allowed_origins=LOCAL_ORIGIN)
    assert _client(settings, client=LOCAL).get("/api/v1/access").json() == {
        "passcode_required": False,
        "granted": True,
    }
    assert _client(settings, client=REMOTE).get("/api/v1/access").json() == {
        "passcode_required": False,
        "granted": False,
    }


def test_access_endpoint_when_deployed(tmp_path: Path) -> None:
    client = _client(_settings(tmp_path))
    assert client.get("/api/v1/access").json() == {"passcode_required": True, "granted": False}
    wrong = client.get("/api/v1/access", headers={PASSCODE_HEADER: "nope"})
    assert wrong.json() == {"passcode_required": True, "granted": False}
    right = client.get("/api/v1/access", headers={PASSCODE_HEADER: PASSCODE})
    assert right.json() == {"passcode_required": True, "granted": True}


# --- Live voice socket ---


def test_deployed_live_voice_with_the_passcode(tmp_path: Path) -> None:
    with (
        _client(_settings(tmp_path)) as client,
        client.websocket_connect(
            LIVE_URL, headers={"origin": SITE}, subprotocols=_subprotocols(PASSCODE)
        ) as ws,
    ):
        assert ws.accepted_subprotocol == "vaanidesk"
        assert ws.receive_json()["type"] == "ready"
        ws.send_json({"type": "end"})


@pytest.mark.parametrize("subprotocols", [None, ["vaanidesk"], _subprotocols("wrong")])
def test_deployed_live_voice_without_the_passcode_is_refused(
    tmp_path: Path, subprotocols: list[str] | None
) -> None:
    with (
        _client(_settings(tmp_path)) as client,
        pytest.raises(WebSocketDisconnect),
        client.websocket_connect(LIVE_URL, headers={"origin": SITE}, subprotocols=subprotocols),
    ):
        pass


def test_deployed_live_voice_refuses_other_sites_even_with_the_passcode(tmp_path: Path) -> None:
    with (
        _client(_settings(tmp_path)) as client,
        pytest.raises(WebSocketDisconnect),
        client.websocket_connect(
            LIVE_URL,
            headers={"origin": "https://evil.example"},
            subprotocols=_subprotocols(PASSCODE),
        ),
    ):
        pass


def test_local_live_voice_accepts_the_subprotocol_without_a_passcode(tmp_path: Path) -> None:
    settings = _settings(tmp_path, environment="local", cors_allowed_origins=LOCAL_ORIGIN)
    with (
        _client(settings, client=LOCAL) as client,
        client.websocket_connect(
            LIVE_URL, headers={"origin": LOCAL_ORIGIN}, subprotocols=["vaanidesk"]
        ) as ws,
    ):
        assert ws.accepted_subprotocol == "vaanidesk"
        assert ws.receive_json()["type"] == "ready"
        ws.send_json({"type": "end"})


# --- DEMO_OPEN_ACCESS (no passcode at all) ---


def test_open_access_lets_everyone_in_without_a_passcode(tmp_path: Path) -> None:
    settings = _settings(tmp_path, demo_open_access=True)
    assert access_granted(settings, "203.0.113.9", None)
    client = _client(settings)
    origin = {"origin": SITE}
    assert client.get("/api/v1/access", headers=origin).json() == {
        "passcode_required": False,
        "granted": True,
    }
    assert client.get("/api/v1/dispatches", headers=origin).status_code == 200
    # A stale or wrong passcode saved in the browser does not get in the way.
    stale = client.get("/api/v1/dispatches", headers={**origin, PASSCODE_HEADER: "old"})
    assert stale.status_code == 200


def test_open_access_still_refuses_other_sites(tmp_path: Path) -> None:
    client = _client(_settings(tmp_path, demo_open_access=True))
    foreign = {"origin": "https://evil.example"}
    assert client.get("/api/v1/dispatches", headers=foreign).status_code == 403
    with (
        client,
        pytest.raises(WebSocketDisconnect),
        client.websocket_connect(LIVE_URL, headers=foreign),
    ):
        pass


def test_open_access_live_voice_without_a_passcode(tmp_path: Path) -> None:
    # The frontend offers no subprotocols when it has no passcode saved.
    with (
        _client(_settings(tmp_path, demo_open_access=True, demo_passcode=None)) as client,
        client.websocket_connect(LIVE_URL, headers={"origin": SITE}) as ws,
    ):
        assert ws.accepted_subprotocol is None
        assert ws.receive_json()["type"] == "ready"
        ws.send_json({"type": "end"})


def test_open_access_is_off_by_default() -> None:
    assert Settings(_env_file=None).demo_open_access is False
