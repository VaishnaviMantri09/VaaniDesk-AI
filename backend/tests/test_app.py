import json
import logging

from fastapi.testclient import TestClient

from app.core.config import Settings
from app.core.logging import CloudLoggingFormatter
from app.main import create_app


def test_docs_enabled_outside_production(client: TestClient) -> None:
    assert client.get("/docs").status_code == 200
    assert client.get("/openapi.json").status_code == 200


def test_docs_disabled_in_production() -> None:
    app = create_app(Settings(_env_file=None, environment="production"))

    with TestClient(app) as client:
        assert client.get("/docs").status_code == 404
        assert client.get("/openapi.json").status_code == 404


def test_cloud_logging_formatter_emits_json_with_severity() -> None:
    record = logging.LogRecord(
        "app.test", logging.WARNING, __file__, 1, "hello %s", ("world",), None
    )

    entry = json.loads(CloudLoggingFormatter().format(record))

    assert entry["severity"] == "WARNING"
    assert entry["message"] == "hello world"
    assert entry["logger"] == "app.test"
    assert "time" in entry
