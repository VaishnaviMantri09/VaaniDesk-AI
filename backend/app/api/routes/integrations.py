"""The generic outbound webhook (not a named CRM/ERP connector) and its local mock receiver.

- ``GET  /api/v1/integrations/webhook``                          configuration (never the URL's
  path, query or secret) and recent deliveries.
- ``POST /api/v1/integrations/webhook/test``                     send a ``webhook.test`` event.
- ``POST /api/v1/integrations/webhook/deliveries/{id}/retry``    resend a failed or unsent event.
- ``POST /api/v1/integrations/mock-receiver``                    local stand-in endpoint: point
  ``INTEGRATION_WEBHOOK_URL`` at it to demonstrate delivery without any external system.
- ``GET  /api/v1/integrations/mock-receiver``                    what it received (in memory).
- ``PUT  /api/v1/integrations/mock-receiver/mode``               ``accept`` or ``fail``.

Loopback connections and allowed origins only. The mock receiver is unavailable when deployed.
"""

import asyncio
from typing import Literal

from fastapi import APIRouter, HTTPException, Request, status
from pydantic import BaseModel, ConfigDict

from app.api.deps import LocalDemoStoreDep, MockReceiverDep, SettingsDep, WebhookSenderDep
from app.api.routes.operations import unavailable
from app.core.config import Settings
from app.schemas.operations import WebhookDeliveryView
from app.services.demo_store import DemoStoreError, ist_now
from app.services.webhooks import (
    DeliveryNotFound,
    MockReceiver,
    ReceivedEvent,
    ReceiverMode,
    attempt_delivery,
    queue_delivery,
)

router = APIRouter(prefix="/integrations", tags=["integrations"])

MAX_RECEIVED_BYTES = 64 * 1024
MAX_DELIVERIES_SHOWN = 30
MOCK_RECEIVER_PATH = "/api/v1/integrations/mock-receiver"


class MockReceiverStatus(BaseModel):
    available: bool
    mode: ReceiverMode
    path: str
    events: list[ReceivedEvent]


class WebhookStatus(BaseModel):
    kind: Literal["generic_webhook"] = "generic_webhook"
    label: str = "Generic outbound webhook (not a CRM/ERP connector)"
    configured: bool
    target: str | None
    signed: bool
    events: list[str]
    deliveries: list[WebhookDeliveryView]
    mock_receiver: MockReceiverStatus


class ModeChange(BaseModel):
    model_config = ConfigDict(extra="forbid")

    mode: ReceiverMode


def _receiver_status(settings: Settings, receiver: MockReceiver) -> MockReceiverStatus:
    return MockReceiverStatus(
        available=not settings.is_deployed,
        mode=receiver.mode,
        path=MOCK_RECEIVER_PATH,
        events=receiver.events() if not settings.is_deployed else [],
    )


def _require_mock(settings: Settings) -> None:
    if settings.is_deployed:
        raise HTTPException(status_code=404, detail="The mock receiver is for local demos only.")


@router.get("/webhook", response_model=WebhookStatus)
async def webhook_status(
    store: LocalDemoStoreDep,
    settings: SettingsDep,
    sender: WebhookSenderDep,
    receiver: MockReceiverDep,
) -> WebhookStatus:
    try:
        state = await asyncio.to_thread(store.snapshot)
    except DemoStoreError as exc:
        raise unavailable(exc) from exc
    return WebhookStatus(
        configured=sender is not None,
        target=sender.target_label if sender is not None else None,
        signed=sender.signed if sender is not None else False,
        events=["dispatch.status_changed", "ticket.created", "webhook.test"],
        deliveries=[d.view() for d in reversed(state.webhook_deliveries)][:MAX_DELIVERIES_SHOWN],
        mock_receiver=_receiver_status(settings, receiver),
    )


def _not_configured() -> HTTPException:
    return HTTPException(
        status_code=409,
        detail={
            "reasons": [
                "No webhook is configured. Set INTEGRATION_WEBHOOK_URL in backend/.env "
                "(for a local demo, the mock receiver: "
                f"http://127.0.0.1:8000{MOCK_RECEIVER_PATH}) and restart the backend."
            ]
        },
    )


@router.post("/webhook/test", response_model=WebhookDeliveryView)
async def send_test_event(
    store: LocalDemoStoreDep, sender: WebhookSenderDep
) -> WebhookDeliveryView:
    if sender is None:
        raise _not_configured()
    try:
        delivery = await asyncio.to_thread(
            store.transact,
            lambda state: queue_delivery(
                state,
                store.clock(),
                "webhook.test",
                None,
                {"message": "Test event from the VaaniDesk local demo."},
                configured=True,
            ),
        )
        return await asyncio.to_thread(attempt_delivery, store, sender, delivery.id)
    except DemoStoreError as exc:
        raise unavailable(exc) from exc


@router.post("/webhook/deliveries/{delivery_id}/retry", response_model=WebhookDeliveryView)
async def retry_delivery(
    delivery_id: str, store: LocalDemoStoreDep, sender: WebhookSenderDep
) -> WebhookDeliveryView:
    if sender is None:
        raise _not_configured()
    try:
        return await asyncio.to_thread(attempt_delivery, store, sender, delivery_id)
    except DeliveryNotFound as exc:
        raise HTTPException(
            status_code=404, detail={"reasons": [f"No delivery {delivery_id}."]}
        ) from exc
    except DemoStoreError as exc:
        raise unavailable(exc) from exc


@router.post("/mock-receiver")
async def mock_receive(
    request: Request, settings: SettingsDep, receiver: MockReceiverDep, _: LocalDemoStoreDep
) -> dict[str, object]:
    _require_mock(settings)
    body = await request.body()
    if len(body) > MAX_RECEIVED_BYTES:
        raise HTTPException(status_code=413, detail="Too large for the mock receiver.")
    secret = settings.integration_webhook_secret
    event = receiver.receive(
        ist_now(),
        body,
        {k.lower(): v for k, v in request.headers.items()},
        secret.get_secret_value() if secret is not None else None,
    )
    if not event.accepted:
        raise HTTPException(
            status_code=event.http_status,
            detail="Mock receiver refused the event"
            + (" (signature check failed)." if event.http_status == 401 else " (fail mode)."),
        )
    return {"received": True, "event_id": event.event_id}


@router.get("/mock-receiver", response_model=MockReceiverStatus)
async def mock_receiver_status(
    settings: SettingsDep, receiver: MockReceiverDep, _: LocalDemoStoreDep
) -> MockReceiverStatus:
    _require_mock(settings)
    return _receiver_status(settings, receiver)


@router.put(
    "/mock-receiver/mode", response_model=MockReceiverStatus, status_code=status.HTTP_200_OK
)
async def set_mock_mode(
    body: ModeChange, settings: SettingsDep, receiver: MockReceiverDep, _: LocalDemoStoreDep
) -> MockReceiverStatus:
    _require_mock(settings)
    receiver.mode = body.mode
    return _receiver_status(settings, receiver)
