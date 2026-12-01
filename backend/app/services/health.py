"""Health reporting, shared by the HTTP and WebSocket health endpoints.

Dependency checks (Firestore, Vertex AI, etc.) belong here once those integrations exist.
"""

import time
from datetime import UTC, datetime

from app import __version__
from app.core.config import Settings
from app.schemas.health import HealthResponse

_PROCESS_STARTED_AT = time.monotonic()


def get_health(settings: Settings) -> HealthResponse:
    return HealthResponse(
        status="ok",
        service=settings.app_name,
        version=__version__,
        environment=settings.environment,
        uptime_seconds=round(time.monotonic() - _PROCESS_STARTED_AT, 3),
        timestamp=datetime.now(UTC),
    )
