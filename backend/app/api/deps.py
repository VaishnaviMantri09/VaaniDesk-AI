"""Shared FastAPI dependencies. Override these in tests via ``app.dependency_overrides``."""

import ipaddress
from functools import cache
from pathlib import Path
from typing import Annotated

from fastapi import Depends, HTTPException, Request

from app.core.config import Settings, get_settings
from app.services.demo_store import DemoStore
from app.services.webhooks import MockReceiver, WebhookSender, webhook_sender

SettingsDep = Annotated[Settings, Depends(get_settings)]


@cache
def get_demo_store(path: Path) -> DemoStore:
    """One store per file, so its lock covers every session and request in this process."""
    return DemoStore(path)


def is_loopback(host: str | None) -> bool:
    try:
        return host is not None and ipaddress.ip_address(host).is_loopback
    except ValueError:
        return False


def require_local_demo(request: Request, settings: SettingsDep) -> DemoStore:
    """The local demo store, for requests from this computer only.

    The demo routes read and write local demo data (confirmed actions, handoffs, uploads), so
    like the live voice socket they answer only loopback connections. A browser request must also
    come from an allowed origin (a cross-site page cannot post an upload or read the records).
    """
    host = request.client.host if request.client else None
    origin = request.headers.get("origin")
    if not is_loopback(host) or (
        origin is not None and origin not in settings.cors_allowed_origins
    ):
        raise HTTPException(
            status_code=403, detail="The demo data is available on this computer only."
        )
    return get_demo_store(settings.demo_store_path)


LocalDemoStoreDep = Annotated[DemoStore, Depends(require_local_demo)]


def get_webhook_sender(settings: SettingsDep) -> WebhookSender | None:
    """The generic outbound webhook, or None when INTEGRATION_WEBHOOK_URL is unset."""
    return webhook_sender(settings)


WebhookSenderDep = Annotated[WebhookSender | None, Depends(get_webhook_sender)]


@cache
def get_mock_receiver() -> MockReceiver:
    """One in-memory mock receiver per process."""
    return MockReceiver()


MockReceiverDep = Annotated[MockReceiver, Depends(get_mock_receiver)]
