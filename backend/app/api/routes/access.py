"""GET ``/api/v1/access``: whether this caller may use the demo data and live voice.

Answers 200, so the frontend can decide whether to ask for the demo passcode before it calls
anything else. Locally no passcode is needed (this computer only); deployed, the passcode is sent
in the ``X-VaaniDesk-Passcode`` header and ``granted`` says whether it matched. A client that
sent too many wrong passcodes gets 429 until it may try again (``app.api.deps``).
"""

from fastapi import APIRouter, Request
from pydantic import BaseModel

from app.api.deps import (
    PASSCODE_HEADER,
    SettingsDep,
    deployed_access,
    is_loopback,
    passcode_attempts,
    too_many_attempts,
)
from app.services.usage_limits import client_address

router = APIRouter(prefix="/access", tags=["access"])


class DemoAccess(BaseModel):
    passcode_required: bool
    granted: bool


@router.get("", response_model=DemoAccess)
async def demo_access(request: Request, settings: SettingsDep) -> DemoAccess:
    host = request.client.host if request.client else None
    if not settings.is_deployed:
        return DemoAccess(passcode_required=False, granted=is_loopback(host))
    attempts = passcode_attempts(request.app)
    client = client_address(settings, request.headers, host)
    access = deployed_access(settings, attempts, client, request.headers.get(PASSCODE_HEADER))
    if access == "throttled":
        raise too_many_attempts(attempts.retry_after(client))
    return DemoAccess(passcode_required=not settings.demo_open_access, granted=access == "granted")
