from collections.abc import Iterator

import pytest
from fastapi.testclient import TestClient

from app.core.config import Settings, get_settings
from app.main import create_app
from app.services.reference_data import ReferenceData, installed
from tests.fixture_data import FIXTURE_DATA


@pytest.fixture(autouse=True)
def fixture_records() -> Iterator[ReferenceData]:
    """Every test runs against the fixed fixture records and clock; the app ships with none."""
    with installed(FIXTURE_DATA) as data:
        yield data


@pytest.fixture
def settings() -> Settings:
    # _env_file=None keeps tests independent of a developer's local backend/.env
    return Settings(_env_file=None, environment="test")


@pytest.fixture
def client(settings: Settings) -> Iterator[TestClient]:
    app = create_app(settings)
    app.dependency_overrides[get_settings] = lambda: settings
    with TestClient(app) as test_client:
        yield test_client
