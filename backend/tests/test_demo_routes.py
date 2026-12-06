"""The local demo routes: saved records with honest integration labels, and SOP upload/search."""

from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.core.config import Settings, get_settings
from app.main import create_app

LOCAL = ("127.0.0.1", 50000)
ORIGIN = {"origin": "http://localhost:3000"}
SOP = "# Warranty claims\n\n## Eligibility\n- Claims are accepted within 12 months of invoice.\n"


def _client(tmp_path: Path, client: tuple[str, int] = LOCAL, **overrides: Any) -> TestClient:
    settings = Settings(
        _env_file=None,
        environment="test",
        demo_store_path=tmp_path / "demo" / "store.json",
        **overrides,
    )
    app = create_app(settings)
    app.dependency_overrides[get_settings] = lambda: settings
    return TestClient(app, client=client)


@pytest.mark.parametrize(
    ("method", "path"),
    [
        ("GET", "/api/v1/demo/records"),
        ("GET", "/api/v1/knowledge/documents"),
        ("POST", "/api/v1/knowledge/search"),
        ("DELETE", "/api/v1/knowledge/documents/DOC-0001"),
    ],
)
def test_only_this_computer_and_allowed_origins(tmp_path: Path, method: str, path: str) -> None:
    remote = _client(tmp_path, client=("203.0.113.9", 50000))
    assert remote.request(method, path, json={"question": "x"}).status_code == 403
    local = _client(tmp_path)
    foreign = {"origin": "https://evil.example"}
    assert local.request(method, path, json={"question": "x"}, headers=foreign).status_code == 403


def test_records_of_an_empty_store_and_integration_labels(tmp_path: Path) -> None:
    body = _client(tmp_path).get("/api/v1/demo/records", headers=ORIGIN).json()
    assert body["readable"] is True
    assert body["store_file"] == "store.json"
    for key in ("stock_adjustments", "workflow_runs", "handoffs", "documents", "audit"):
        assert body[key] == []
    assert "sessions" not in body  # conversations are not recorded
    labels = {i["id"]: i["status"] for i in body["integrations"]}
    assert labels == {
        "gemini_live": "off",
        "handoff": "local_demo",
        "sop_search": "local_demo",
        "stock_updates": "local_demo",
        "purchasing": "local_demo",
        "out_of_stock_report": "local_demo",
        "dispatch_logging": "local_demo",
        "ticket_creation": "local_demo",
        "crm_erp": "off",
    }
    sop = next(i for i in body["integrations"] if i["id"] == "sop_search")
    assert "Not Vertex AI Search" in sop["detail"]


def test_only_configured_destinations_are_labelled_real(tmp_path: Path) -> None:
    client = _client(
        tmp_path,
        live_voice_enabled=True,
        live_voice_mode="gemini",
        handoff_webhook_url="https://hooks.example/secret-token",
    )
    response = client.get("/api/v1/demo/records", headers=ORIGIN)
    labels = {i["id"]: i["status"] for i in response.json()["integrations"]}
    assert (labels["gemini_live"], labels["handoff"]) == ("real", "real")
    assert "secret-token" not in response.text


def test_a_damaged_store_is_reported_not_overwritten(tmp_path: Path) -> None:
    path = tmp_path / "demo" / "store.json"
    path.parent.mkdir()
    path.write_text("{not json", encoding="utf-8")
    body = _client(tmp_path).get("/api/v1/demo/records").json()
    assert body["readable"] is False and "damaged" in body["problem"]
    assert path.read_text(encoding="utf-8") == "{not json"


def test_upload_list_search_delete(tmp_path: Path) -> None:
    client = _client(tmp_path)
    created = client.post(
        "/api/v1/knowledge/documents",
        json={"file_name": "warranty.md", "content": SOP},
        headers=ORIGIN,
    )
    assert created.status_code == 201
    assert created.json()["section_headings"] == ["Eligibility"]
    assert [d["id"] for d in client.get("/api/v1/knowledge/documents").json()] == ["DOC-0001"]

    question = "Within how many months are warranty claims accepted?"
    answer = client.post("/api/v1/knowledge/search", json={"question": question}).json()
    assert answer["outcome"] == "found"
    assert answer["passages"][0]["file_name"] == "warranty.md"

    missing = client.post(
        "/api/v1/knowledge/search", json={"question": "What is the parental leave policy?"}
    ).json()
    assert missing["outcome"] == "not_found"

    refused = client.post(
        "/api/v1/knowledge/documents", json={"file_name": "sop.pdf", "content": "%PDF"}
    )
    assert refused.status_code == 422
    assert "not supported" in refused.json()["detail"]["reasons"][0]

    assert client.delete("/api/v1/knowledge/documents/DOC-0001").status_code == 204
    assert client.delete("/api/v1/knowledge/documents/DOC-0001").status_code == 404
    records = client.get("/api/v1/demo/records").json()
    assert [e["event"] for e in records["audit"]] == ["document_deleted", "document_uploaded"]
