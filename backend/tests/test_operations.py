"""Dispatch logging, ticket creation and the generic webhook (with the local mock receiver)."""

import json
import logging
import re
import urllib.error
import urllib.request
from pathlib import Path
from types import TracebackType
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.api.deps import get_mock_receiver, get_webhook_sender
from app.core.config import Settings, get_settings
from app.main import create_app
from app.services.operations_data import (
    SAMPLE_CUSTOMERS,
    SAMPLE_DISPATCHES,
    SAMPLE_MEMBER_ROLES,
    SAMPLE_NOW,
)
from app.services.webhooks import MockReceiver, WebhookSender, sign, verify_signature

LOCAL = ("127.0.0.1", 50000)
ORIGIN = {"origin": "http://localhost:3000"}
MOCK_URL = "http://127.0.0.1:8000/api/v1/integrations/mock-receiver?token=SECRET-IN-URL"
SECRET = "test-signing-secret"


class _Response:
    def __init__(self, status: int) -> None:
        self.status = status

    def __enter__(self) -> "_Response":
        return self

    def __exit__(
        self,
        exc_type: type[BaseException] | None,
        exc: BaseException | None,
        tb: TracebackType | None,
    ) -> None:
        return None


def _make(
    tmp_path: Path, *, webhook: str | None = None, secret: str | None = None, opener: Any = None
) -> tuple[TestClient, MockReceiver]:
    settings = Settings(
        _env_file=None,
        environment="test",
        demo_store_path=tmp_path / "demo" / "store.json",
        integration_webhook_url=webhook,
        integration_webhook_secret=secret,
    )
    app = create_app(settings)
    receiver = MockReceiver()
    app.dependency_overrides[get_settings] = lambda: settings
    app.dependency_overrides[get_mock_receiver] = lambda: receiver
    client = TestClient(app, client=LOCAL, headers=ORIGIN)

    if webhook is not None:

        def via_test_client(request: urllib.request.Request, timeout: float) -> _Response:
            # Routes the real HTTP request into this app's mock receiver.
            response = client.post(
                "/api/v1/integrations/mock-receiver",
                content=request.data,  # type: ignore[arg-type]
                headers={k: v for k, v in request.header_items() if k.lower() != "origin"},
            )
            return _Response(response.status_code)

        sender = WebhookSender(webhook, secret, opener=opener or via_test_client)
        app.dependency_overrides[get_webhook_sender] = lambda: sender
    return client, receiver


def _ticket(**overrides: Any) -> dict[str, Any]:
    body: dict[str, Any] = {
        "customer_id": "CUS-002",
        "subject": "  Wrong cable length  ",
        "summary": "Received 90 m coils instead of 100 m.\nNeeds a replacement.",
        "category": "product-quality",
        "priority": "high",
        "channel": "phone",
        "language": "mr-IN",
    }
    body.update(overrides)
    return body


def _dispatch(**overrides: Any) -> dict[str, Any]:
    body: dict[str, Any] = {
        "customer_id": "CUS-002",
        "items": [{"product_id": "PRD-002", "quantity": 10}],
        "assignee_id": "TM-04",
    }
    body.update(overrides)
    return body


# --- Dispatch creation & logging ---


def test_dispatch_is_created_listed_fetched_and_updated(tmp_path: Path) -> None:
    client, _ = _make(tmp_path)
    created = client.post("/api/v1/dispatches", json=_dispatch(order_ref="SO-5100"))
    assert created.status_code == 201, created.text
    dispatch = created.json()["dispatch"]
    assert dispatch["id"] == "DSP-5001"
    assert dispatch["order_ref"] == "SO-5100"
    assert dispatch["status"] == "scheduled"
    assert dispatch["destination"] == {"city": "Pune", "state": "Maharashtra"}
    assert dispatch["items"] == [{"product_id": "PRD-002", "quantity": 10}]
    assert dispatch["assignee_id"] == "TM-04"
    assert dispatch["created_at"] == SAMPLE_NOW.isoformat()
    assert created.json()["webhook"]["status"] == "not_configured"

    # A second dispatch gets the next ID and an auto-generated order ref.
    second = client.post("/api/v1/dispatches", json=_dispatch(assignee_id=None)).json()["dispatch"]
    assert second["id"] == "DSP-5002"
    assert second["order_ref"] == "SO-5002"

    # Survives restart and can be fetched individually.
    again, _ = _make(tmp_path)
    listed = again.get("/api/v1/dispatches").json()
    assert [d["dispatch"]["id"] for d in listed] == ["DSP-5001", "DSP-5002"]
    fetched = again.get("/api/v1/dispatches/DSP-5001")
    assert fetched.status_code == 200
    assert fetched.json()["dispatch"]["order_ref"] == "SO-5100"
    assert again.get("/api/v1/dispatches/DSP-1043").status_code == 404

    # Newly created dispatches can transition through the status lifecycle.
    packed = again.post(
        "/api/v1/dispatches/changes",
        json={"dispatch_id": "DSP-5001", "previous_status": "scheduled", "new_status": "packed"},
    )
    assert packed.status_code == 201, packed.text
    assert packed.json()["change"]["dispatch_id"] == "DSP-5001"
    in_transit = again.post(
        "/api/v1/dispatches/changes",
        json={"dispatch_id": "DSP-5001", "previous_status": "packed", "new_status": "in-transit"},
    )
    assert in_transit.status_code == 201

    # Unassigned created dispatch cannot move to in-transit.
    pack_unassigned = again.post(
        "/api/v1/dispatches/changes",
        json={"dispatch_id": "DSP-5002", "previous_status": "scheduled", "new_status": "packed"},
    )
    assert pack_unassigned.status_code == 201
    blocked = again.post(
        "/api/v1/dispatches/changes",
        json={"dispatch_id": "DSP-5002", "previous_status": "packed", "new_status": "in-transit"},
    )
    assert blocked.status_code == 422
    assert "delivery team member" in " ".join(blocked.json()["detail"]["reasons"])


@pytest.mark.parametrize(
    ("overrides", "fragment"),
    [
        ({"customer_id": "CUS-999"}, "Choose a saved customer"),
        ({"order_ref": "ORD-123"}, "start with SO-"),
        ({"items": [{"product_id": "PRD-999", "quantity": 5}]}, "is not in the inventory"),
        (
            {
                "items": [
                    {"product_id": "PRD-002", "quantity": 5},
                    {"product_id": "PRD-002", "quantity": 2},
                ]
            },
            "more than once",
        ),
        ({"assignee_id": "TM-06"}, "delivery team member"),
        (
            {
                "scheduled_for": "2026-12-02T14:00:00+05:30",
                "expected_by": "2026-12-02T12:00:00+05:30",
            },
            "on or after the scheduled time",
        ),
    ],
)
def test_dispatch_create_validation(
    tmp_path: Path, overrides: dict[str, Any], fragment: str
) -> None:
    client, _ = _make(tmp_path)
    response = client.post("/api/v1/dispatches", json=_dispatch(**overrides))
    assert response.status_code == 422
    assert fragment in " ".join(response.json()["detail"]["reasons"])
    assert client.get("/api/v1/dispatches").json() == []


def test_dispatch_create_rejects_empty_items_and_unknown_fields(tmp_path: Path) -> None:
    client, _ = _make(tmp_path)
    assert client.post("/api/v1/dispatches", json=_dispatch(items=[])).status_code == 422
    assert client.post("/api/v1/dispatches", json=_dispatch(status="delivered")).status_code == 422
    foreign = {"origin": "https://evil.example"}
    assert client.get("/api/v1/dispatches", headers=foreign).status_code == 403
    assert client.post("/api/v1/dispatches", json=_dispatch(), headers=foreign).status_code == 403


# --- Dispatch logging ---


def test_dispatch_change_is_saved_and_survives_a_restart(tmp_path: Path) -> None:
    client, _ = _make(tmp_path)
    response = client.post(
        "/api/v1/dispatches/changes",
        json={
            "dispatch_id": "DSP-1045",
            "previous_status": "packed",
            "new_status": "in-transit",
            "reason": "  Vehicle   MH12 AB 1234 ",
        },
    )
    assert response.status_code == 201, response.text
    body = response.json()
    assert body["change"]["id"] == "DSC-0001"
    assert body["change"]["reason"] == "Vehicle MH12 AB 1234"
    assert body["change"]["effective_at"] == SAMPLE_NOW.isoformat()
    assert body["webhook"]["status"] == "not_configured"

    # A new app over the same file (a backend restart) still has it.
    again, _ = _make(tmp_path)
    saved = again.get("/api/v1/dispatches/changes").json()
    assert [s["change"]["new_status"] for s in saved] == ["in-transit"]
    assert saved[0]["webhook"]["status"] == "not_configured"

    # The next change must start from the saved status.
    stale = again.post(
        "/api/v1/dispatches/changes",
        json={
            "dispatch_id": "DSP-1045",
            "previous_status": "packed",
            "new_status": "cancelled",
            "reason": "x",
        },
    )
    assert stale.status_code == 409
    ok = again.post(
        "/api/v1/dispatches/changes",
        json={
            "dispatch_id": "DSP-1045",
            "previous_status": "in-transit",
            "new_status": "delivered",
        },
    )
    assert ok.status_code == 201
    assert ok.json()["change"]["sequence"] == 2


@pytest.mark.parametrize(
    ("body", "code", "fragment"),
    [
        (
            {"dispatch_id": "DSP-9999", "previous_status": "packed", "new_status": "in-transit"},
            404,
            "was not found",
        ),
        (
            {"dispatch_id": "DSP-1043", "previous_status": "scheduled", "new_status": "delivered"},
            422,
            "cannot be marked delivered",
        ),
        (
            {
                "dispatch_id": "DSP-1047",
                "previous_status": "in-transit",
                "new_status": "cancelled",
                "reason": "customer cancelled",
            },
            422,
            "cannot be marked cancelled",
        ),
        (
            {"dispatch_id": "DSP-1043", "previous_status": "scheduled", "new_status": "cancelled"},
            422,
            "reason for cancelling",
        ),
        (
            {"dispatch_id": "DSP-1036", "previous_status": "delivered", "new_status": "delivered"},
            422,
            "already delivered",
        ),
        (
            {
                "dispatch_id": "DSP-1043",
                "previous_status": "scheduled",
                "new_status": "packed",
                "reason": "x" * 201,
            },
            422,
            "200 characters",
        ),
    ],
)
def test_dispatch_rules_are_enforced(
    tmp_path: Path, body: dict[str, Any], code: int, fragment: str
) -> None:
    client, _ = _make(tmp_path)
    response = client.post("/api/v1/dispatches/changes", json=body)
    assert response.status_code == code
    assert fragment in " ".join(response.json()["detail"]["reasons"])
    assert client.get("/api/v1/dispatches/changes").json() == []


# --- Tickets ---


def test_ticket_is_created_listed_and_fetched(tmp_path: Path) -> None:
    client, _ = _make(tmp_path)
    response = client.post(
        "/api/v1/tickets", json=_ticket(dispatch_id="DSP-1043", assignee_id="TM-06")
    )
    assert response.status_code == 201, response.text
    ticket = response.json()["ticket"]
    assert ticket["id"] == "TKT-5001"
    assert ticket["status"] == "open"
    assert ticket["subject"] == "Wrong cable length"
    assert ticket["summary"] == "Received 90 m coils instead of 100 m. Needs a replacement."
    assert ticket["created_at"] == SAMPLE_NOW.isoformat()

    second = client.post("/api/v1/tickets", json=_ticket()).json()["ticket"]
    assert second["id"] == "TKT-5002"

    again, _ = _make(tmp_path)
    assert [t["ticket"]["id"] for t in again.get("/api/v1/tickets").json()] == [
        "TKT-5001",
        "TKT-5002",
    ]
    assert again.get("/api/v1/tickets/TKT-5001").json()["ticket"]["dispatch_id"] == "DSP-1043"
    assert again.get("/api/v1/tickets/TKT-2041").status_code == 404


@pytest.mark.parametrize(
    ("overrides", "fragment"),
    [
        ({"customer_id": "CUS-999"}, "Choose a saved customer"),
        ({"subject": "   "}, "Enter a subject"),
        ({"subject": "x" * 121}, "120 characters"),
        ({"summary": "!!"}, "Describe the issue"),
        ({"assignee_id": "TM-04"}, "support team member"),
        ({"dispatch_id": "DSP-1036"}, "different customer"),
        ({"dispatch_id": "DSP-0000"}, "was not found"),
    ],
)
def test_ticket_validation(tmp_path: Path, overrides: dict[str, Any], fragment: str) -> None:
    client, _ = _make(tmp_path)
    response = client.post("/api/v1/tickets", json=_ticket(**overrides))
    assert response.status_code == 422
    assert fragment in " ".join(response.json()["detail"]["reasons"])
    assert client.get("/api/v1/tickets").json() == []


def test_ticket_enum_and_unknown_fields_are_refused(tmp_path: Path) -> None:
    client, _ = _make(tmp_path)
    assert client.post("/api/v1/tickets", json=_ticket(priority="p0")).status_code == 422
    assert client.post("/api/v1/tickets", json=_ticket(status="closed")).status_code == 422


def test_operations_answer_this_computer_only(tmp_path: Path) -> None:
    client, _ = _make(tmp_path)
    foreign = {"origin": "https://evil.example"}
    assert client.get("/api/v1/tickets", headers=foreign).status_code == 403
    assert client.post("/api/v1/tickets", json=_ticket(), headers=foreign).status_code == 403
    assert client.get("/api/v1/dispatches/changes", headers=foreign).status_code == 403


# --- Generic webhook + mock receiver ---


def test_webhook_delivers_signed_events_to_the_mock_receiver(tmp_path: Path) -> None:
    client, receiver = _make(tmp_path, webhook=MOCK_URL, secret=SECRET)
    ticket = client.post("/api/v1/tickets", json=_ticket()).json()
    assert ticket["webhook"]["status"] == "delivered"
    assert ticket["webhook"]["http_status"] == 200
    change = client.post(
        "/api/v1/dispatches/changes",
        json={"dispatch_id": "DSP-1044", "previous_status": "scheduled", "new_status": "packed"},
    ).json()
    assert change["webhook"]["status"] == "delivered"

    events = receiver.events()
    assert [(e.event_type, e.record_id, e.signature) for e in events] == [
        ("dispatch.status_changed", "DSC-0001", "valid"),
        ("ticket.created", "TKT-5001", "valid"),
    ]
    status = client.get("/api/v1/integrations/webhook").json()
    assert status["configured"] is True and status["signed"] is True
    assert status["target"] == "http://127.0.0.1:8000"
    assert "SECRET-IN-URL" not in json.dumps(status)
    assert len(status["mock_receiver"]["events"]) == 2


def test_failed_delivery_keeps_the_record_and_can_be_retried(tmp_path: Path) -> None:
    client, receiver = _make(tmp_path, webhook=MOCK_URL)
    assert (
        client.put("/api/v1/integrations/mock-receiver/mode", json={"mode": "fail"}).json()["mode"]
        == "fail"
    )
    saved = client.post("/api/v1/tickets", json=_ticket())
    assert saved.status_code == 201
    webhook = saved.json()["webhook"]
    assert webhook["status"] == "failed" and webhook["http_status"] == 503
    assert client.get("/api/v1/tickets").json()[0]["webhook"]["status"] == "failed"

    client.put("/api/v1/integrations/mock-receiver/mode", json={"mode": "accept"})
    retried = client.post(f"/api/v1/integrations/webhook/deliveries/{webhook['id']}/retry").json()
    assert retried["status"] == "delivered" and retried["attempts"] == 2
    # Same event both times, so a receiver can de-duplicate.
    ids = {e.event_id for e in receiver.events()}
    assert len(ids) == 1 and len(receiver.events()) == 2
    # A delivered event is not sent again.
    client.post(f"/api/v1/integrations/webhook/deliveries/{webhook['id']}/retry")
    assert len(receiver.events()) == 2


def test_unreachable_endpoint_is_reported_without_leaking_the_url(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    def refuse(request: urllib.request.Request, timeout: float) -> _Response:
        raise urllib.error.URLError("connection refused")

    client, _ = _make(tmp_path, webhook=MOCK_URL, secret=SECRET, opener=refuse)
    with caplog.at_level(logging.DEBUG):
        saved = client.post(
            "/api/v1/dispatches/changes",
            json={
                "dispatch_id": "DSP-1044",
                "previous_status": "scheduled",
                "new_status": "packed",
            },
        )
    assert saved.status_code == 201
    assert saved.json()["webhook"]["status"] == "failed"
    assert "URLError" in saved.json()["webhook"]["detail"]
    everything = caplog.text + json.dumps(client.get("/api/v1/integrations/webhook").json())
    assert "SECRET-IN-URL" not in everything
    assert SECRET not in everything
    stored = (tmp_path / "demo" / "store.json").read_text()
    assert "SECRET-IN-URL" not in stored and SECRET not in stored


def test_test_event_and_unconfigured_webhook(tmp_path: Path) -> None:
    unconfigured, _ = _make(tmp_path / "a")
    assert unconfigured.post("/api/v1/integrations/webhook/test").status_code == 409
    assert unconfigured.get("/api/v1/integrations/webhook").json()["configured"] is False

    client, receiver = _make(tmp_path / "b", webhook=MOCK_URL)
    delivered = client.post("/api/v1/integrations/webhook/test").json()
    assert delivered["status"] == "delivered" and delivered["event_type"] == "webhook.test"
    assert receiver.events()[0].signature == "not_checked"


def test_mock_receiver_rejects_a_bad_signature(tmp_path: Path) -> None:
    client, receiver = _make(tmp_path, webhook=MOCK_URL, secret=SECRET)
    response = client.post(
        "/api/v1/integrations/mock-receiver",
        content=b'{"id":"evt_x","type":"ticket.created"}',
        headers={"X-VaaniDesk-Timestamp": "1", "X-VaaniDesk-Signature": "sha256=bad"},
    )
    assert response.status_code == 401
    assert receiver.events()[0].signature == "invalid"


def test_mock_receiver_is_unavailable_when_deployed(tmp_path: Path) -> None:
    settings = Settings(
        _env_file=None,
        environment="production",
        demo_store_path=tmp_path / "s.json",
        demo_passcode="open-sesame",
    )
    app = create_app(settings)
    app.dependency_overrides[get_settings] = lambda: settings
    client = TestClient(app, client=LOCAL)
    passcode = {"X-VaaniDesk-Passcode": "open-sesame"}
    response = client.post("/api/v1/integrations/mock-receiver", content=b"{}", headers=passcode)
    assert response.status_code == 404


def test_signature_helpers() -> None:
    header = sign(SECRET, "1700000000", b"{}")
    assert verify_signature(SECRET, "1700000000", b"{}", header)
    assert not verify_signature(SECRET, "1700000001", b"{}", header)
    assert not verify_signature(SECRET, None, b"{}", header)


def test_webhook_url_must_be_https_or_local() -> None:
    with pytest.raises(ValueError, match="https"):
        Settings(_env_file=None, integration_webhook_url="http://example.com/hook")
    assert Settings(_env_file=None, integration_webhook_url="  ").integration_webhook_url is None


# --- Parity with the frontend sample data ---

REPO_ROOT = Path(__file__).resolve().parents[2]
MOCK = REPO_ROOT / "frontend" / "src" / "lib" / "mock"


def _field(block: str, key: str) -> str | None:
    match = re.search(rf"\b{key}: (\"[^\"]*\"|null)", block)
    if match is None:
        pytest.fail(f"{key} not found in a frontend dispatch record")
    value = match.group(1)
    return None if value == "null" else json.loads(value)


def test_sample_dispatches_match_the_frontend() -> None:
    source = (MOCK / "dispatches.ts").read_text(encoding="utf-8")
    blocks = re.split(r"\n  \{\n", source.split("export const dispatches: Dispatch[] = [", 1)[1])
    frontend = [
        (
            _field(b, "id"),
            _field(b, "orderRef"),
            _field(b, "customerId"),
            _field(b, "status"),
            _field(b, "assigneeId"),
            _field(b, "updatedAt"),
        )
        for b in blocks[1:]
    ]
    backend = [
        (d.id, d.order_ref, d.customer_id, d.status, d.assignee_id, d.updated_at.isoformat())
        for d in SAMPLE_DISPATCHES.values()
    ]
    assert frontend == backend


def test_sample_customers_members_and_clock_match_the_frontend() -> None:
    customers = re.findall(
        r'\{ id: "(CUS-\d+)", name: "([^"]+)"', (MOCK / "customers.ts").read_text(encoding="utf-8")
    )
    assert dict(customers) == SAMPLE_CUSTOMERS
    members = re.findall(
        r'\{ id: "(TM-\d+)", name: "[^"]+", initials: "[^"]+", role: "([^"]+)"',
        (MOCK / "workspace.ts").read_text(encoding="utf-8"),
    )
    assert dict(members) == SAMPLE_MEMBER_ROLES
    clock = (MOCK / "clock.ts").read_text(encoding="utf-8")
    assert f'SAMPLE_NOW: ISODateTime = "{SAMPLE_NOW.isoformat()}"' in clock
    tickets = re.findall(r'id: "TKT-(\d+)"', (MOCK / "tickets.ts").read_text(encoding="utf-8"))
    assert tickets and max(int(n) for n in tickets) < 5001


def test_access_log_lines_never_carry_a_query_string() -> None:
    from app.core.logging import RedactQueryStringFilter

    record = logging.LogRecord(
        "uvicorn.access",
        logging.INFO,
        __file__,
        1,
        '%s - "%s %s HTTP/%s" %d',
        (
            "127.0.0.1:1",
            "POST",
            "/api/v1/integrations/mock-receiver?token=SECRET-IN-URL",
            "1.1",
            200,
        ),
        None,
    )
    assert RedactQueryStringFilter().filter(record)
    assert "SECRET-IN-URL" not in record.getMessage()
    assert "/api/v1/integrations/mock-receiver?[redacted]" in record.getMessage()
