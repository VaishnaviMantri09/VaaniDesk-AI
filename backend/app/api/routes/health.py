from fastapi import APIRouter, WebSocket

from app.api.deps import SettingsDep
from app.schemas.health import HealthResponse, LivenessResponse
from app.services.health import get_health

# Unversioned liveness probe for Cloud Run / load balancers. Note: Cloud Run reserves
# some paths ending in "z" (e.g. /healthz), so we use /health.
liveness_router = APIRouter(tags=["health"])

# Versioned, detailed health endpoints mounted under /api/v1.
router = APIRouter(prefix="/health", tags=["health"])


@liveness_router.get("/health")
async def liveness() -> LivenessResponse:
    return LivenessResponse()


@router.get("")
async def health(settings: SettingsDep) -> HealthResponse:
    return get_health(settings)


@router.websocket("/ws")
async def health_ws(websocket: WebSocket, settings: SettingsDep) -> None:
    """Verifies the WebSocket transport end to end: sends one health payload, then closes."""
    await websocket.accept()
    await websocket.send_text(get_health(settings).model_dump_json())
    await websocket.close()
