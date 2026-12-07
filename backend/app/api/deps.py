"""Shared FastAPI dependencies. Override these in tests via ``app.dependency_overrides``."""

import base64
import binascii
import hmac
import ipaddress
import logging
from functools import cache
from pathlib import Path
from typing import Annotated, Literal

from fastapi import Depends, FastAPI, HTTPException, Request

from app.core.config import Settings, get_settings
from app.services.demo_store import DemoStore
from app.services.usage_limits import PasscodeAttempts, client_address
from app.services.webhooks import MockReceiver, WebhookSender, webhook_sender

logger = logging.getLogger(__name__)

SettingsDep = Annotated[Settings, Depends(get_settings)]


@cache
def get_demo_store(path: Path) -> DemoStore:
    """One store per file, so its lock covers every session and request in this process."""
    return DemoStore(path)


PASSCODE_HEADER = "X-VaaniDesk-Passcode"
"""HTTP header carrying the demo passcode (deployed backends only)."""

LIVE_SUBPROTOCOL = "vaanidesk"
"""WebSocket subprotocol the live socket accepts. Browsers cannot set headers on a WebSocket, so
the passcode travels as a second subprotocol: ``passcode.<base64url of the UTF-8 passcode>``."""

PASSCODE_SUBPROTOCOL_PREFIX = "passcode."

LOCAL_ONLY = "The demo data is available on this computer only."
PASSCODE_NEEDED = "Enter the demo passcode to use VaaniDesk."


def is_loopback(host: str | None) -> bool:
    try:
        return host is not None and ipaddress.ip_address(host).is_loopback
    except ValueError:
        return False


def passcode_matches(settings: Settings, offered: str | None) -> bool:
    """True if ``offered`` is the configured DEMO_PASSCODE (constant-time). False while unset."""
    if settings.demo_passcode is None or offered is None:
        return False
    expected = settings.demo_passcode.get_secret_value().encode()
    return hmac.compare_digest(offered.strip().encode(), expected)


def access_granted(settings: Settings, host: str | None, passcode: str | None) -> bool:
    """Who may use the demo data and live voice.

    Locally (ENVIRONMENT local/test): connections from this computer only, no passcode.
    Deployed (staging/production): any computer with the demo passcode; nobody while it is unset.
    With DEMO_OPEN_ACCESS=true: any computer, passcode or not.
    """
    if settings.is_deployed:
        return settings.demo_open_access or passcode_matches(settings, passcode)
    return is_loopback(host)


def passcode_from_subprotocols(offered: list[str]) -> str | None:
    """The passcode in a live socket's subprotocol list, or None if absent or malformed."""
    for protocol in offered:
        if protocol.startswith(PASSCODE_SUBPROTOCOL_PREFIX):
            encoded = protocol.removeprefix(PASSCODE_SUBPROTOCOL_PREFIX)
            try:
                decoded = base64.b64decode(
                    encoded + "=" * (-len(encoded) % 4), altchars=b"-_", validate=True
                ).decode()
            except (binascii.Error, UnicodeDecodeError):
                return None
            return decoded or None
    return None


DeployedAccess = Literal["granted", "refused", "throttled"]


def passcode_attempts(app: FastAPI) -> PasscodeAttempts:
    """The app's wrong-passcode counter (one per app, so per process)."""
    attempts: PasscodeAttempts | None = getattr(app.state, "passcode_attempts", None)
    if attempts is None:
        attempts = app.state.passcode_attempts = PasscodeAttempts()
    return attempts


def deployed_access(
    settings: Settings, attempts: PasscodeAttempts, client: str, passcode: str | None
) -> DeployedAccess:
    """The passcode check of a deployed backend, with wrong guesses limited per client.

    A client over the limit is refused without its passcode being checked. A missing passcode
    is not a guess (the app asks for access before the passcode is entered), so it is not
    counted; a wrong one is. With DEMO_OPEN_ACCESS=true everyone is let in and nothing is counted.
    """
    if settings.demo_open_access:
        return "granted"
    if attempts.retry_after(client) is not None:
        return "throttled"
    if passcode_matches(settings, passcode):
        return "granted"
    if passcode is not None and passcode.strip():
        attempts.record_failure(client)
        retry_after = attempts.retry_after(client)
        if retry_after is not None:
            # A security event worth seeing in the logs (the address, never the passcode).
            logger.warning(
                "Too many wrong passcodes from %s: refused for %d s", client, retry_after
            )
    return "refused"


def too_many_attempts(retry_after: int | None) -> HTTPException:
    minutes = max(1, -(-(retry_after or 60) // 60))
    return HTTPException(
        status_code=429,
        detail=f"Too many wrong passcodes. Try again in {minutes} minute"
        f"{'s' if minutes != 1 else ''}.",
        headers={"Retry-After": str(retry_after or 60)},
    )


def require_demo_access(request: Request, settings: SettingsDep) -> DemoStore:
    """The local demo store, for callers allowed to use it (see ``access_granted``).

    The demo routes read and write demo data (confirmed actions, handoffs, uploads), so like the
    live voice socket they answer this computer only, or, when deployed, holders of the demo
    passcode (with wrong guesses limited per client). A browser request must also come from an
    allowed origin (a cross-site page cannot post an upload or read the records).
    """
    host = request.client.host if request.client else None
    origin = request.headers.get("origin")
    if origin is not None and origin not in settings.cors_allowed_origins:
        foreign = "This site may not use the VaaniDesk demo."
        raise HTTPException(status_code=403, detail=foreign if settings.is_deployed else LOCAL_ONLY)
    if not settings.is_deployed:
        if not is_loopback(host):
            raise HTTPException(status_code=403, detail=LOCAL_ONLY)
        return get_demo_store(settings.demo_store_path)

    attempts = passcode_attempts(request.app)
    client = client_address(settings, request.headers, host)
    access = deployed_access(settings, attempts, client, request.headers.get(PASSCODE_HEADER))
    if access == "throttled":
        raise too_many_attempts(attempts.retry_after(client))
    if access == "refused":
        if settings.demo_passcode is None:
            raise HTTPException(status_code=403, detail="This demo server has no passcode set.")
        raise HTTPException(
            status_code=401,
            detail=PASSCODE_NEEDED,
            headers={"WWW-Authenticate": "VaaniDesk-Passcode"},
        )
    return get_demo_store(settings.demo_store_path)


LocalDemoStoreDep = Annotated[DemoStore, Depends(require_demo_access)]


def get_webhook_sender(settings: SettingsDep) -> WebhookSender | None:
    """The generic outbound webhook, or None when INTEGRATION_WEBHOOK_URL is unset."""
    return webhook_sender(settings)


WebhookSenderDep = Annotated[WebhookSender | None, Depends(get_webhook_sender)]


@cache
def get_mock_receiver() -> MockReceiver:
    """One in-memory mock receiver per process."""
    return MockReceiver()


MockReceiverDep = Annotated[MockReceiver, Depends(get_mock_receiver)]
