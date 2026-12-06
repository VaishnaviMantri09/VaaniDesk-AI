"""Generic outbound webhook for dispatch and ticket events, plus a local mock receiver.

This is a **generic webhook**, not an integration with any named CRM or ERP. Whatever system
receives it decides what to do with the event.

- **Record first, deliver second.** The dispatch change or ticket is saved together with a
  delivery entry in one transaction. Only then is the event sent, so a slow, failing or
  unreachable endpoint can never lose the record. The delivery entry stores the outcome.
- **One POST per attempt, no automatic retries.** A failed delivery can be retried from the
  UI or API; the retry resends the identical event (same ``id``) so receivers can de-duplicate.
- **Secrets stay secret.** The URL (which may hold a token) and the signing secret are
  ``SecretStr`` settings. They are never logged, stored with deliveries, or returned by the API;
  log lines carry only the delivery id, event type, HTTP status or exception type.
- **Signed when a secret is set.** ``X-VaaniDesk-Signature: sha256=<hex>`` is an HMAC-SHA256 of
  ``"<X-VaaniDesk-Timestamp>.<raw body>"``.

``MockReceiver`` is a local stand-in endpoint (``POST /api/v1/integrations/mock-receiver``) that
records what it receives in memory and can be switched to refuse events, to demonstrate a
failure and a retry without any external system.
"""

import hmac
import json
import logging
import secrets
import time
import urllib.error
import urllib.request
from collections import deque
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime
from typing import Any, Literal
from urllib.parse import urlsplit

from pydantic import AwareDatetime, BaseModel

from app.core.config import Settings
from app.schemas.actions import DemoStoreState
from app.schemas.operations import WebhookDelivery, WebhookDeliveryView, WebhookEventType
from app.services.demo_store import DemoStore, DemoStoreError, append_audit

logger = logging.getLogger(__name__)

WEBHOOK_TIMEOUT_SECONDS = 5.0
MAX_DELIVERIES_KEPT = 200
EVENT_SOURCE = "vaanidesk-local-demo"
SIGNATURE_HEADER = "X-VaaniDesk-Signature"
TIMESTAMP_HEADER = "X-VaaniDesk-Timestamp"
EVENT_HEADER = "X-VaaniDesk-Event"
DELIVERY_HEADER = "X-VaaniDesk-Delivery"

NOT_CONFIGURED_DETAIL = (
    "No webhook is configured (INTEGRATION_WEBHOOK_URL is unset), so nothing was sent. "
    "The record is saved locally."
)

Opener = Callable[..., Any]


def sign(secret: str, timestamp: str, body: bytes) -> str:
    digest = hmac.new(secret.encode("utf-8"), timestamp.encode("ascii") + b"." + body, "sha256")
    return f"sha256={digest.hexdigest()}"


def verify_signature(secret: str, timestamp: str | None, body: bytes, header: str | None) -> bool:
    if not timestamp or not header:
        return False
    return hmac.compare_digest(sign(secret, timestamp, body), header)


@dataclass(frozen=True)
class SendResult:
    status: Literal["delivered", "failed"]
    http_status: int | None
    detail: str


class WebhookSender:
    """One POST to the configured URL per call. No retries, short timeout."""

    def __init__(
        self,
        url: str,
        secret: str | None,
        *,
        timeout: float = WEBHOOK_TIMEOUT_SECONDS,
        opener: Opener = urllib.request.urlopen,
    ) -> None:
        self._url = url
        self._secret = secret
        self._timeout = timeout
        self._open = opener

    @property
    def signed(self) -> bool:
        return self._secret is not None

    @property
    def target_label(self) -> str:
        """Scheme and host only: the path or query may hold a token."""
        parts = urlsplit(self._url)
        return f"{parts.scheme}://{parts.netloc.rsplit('@', 1)[-1]}"

    def send(self, delivery_id: str, event_type: str, payload: dict[str, object]) -> SendResult:
        body = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        timestamp = str(int(time.time()))
        headers = {
            "Content-Type": "application/json",
            "User-Agent": "VaaniDesk-demo-webhook",
            EVENT_HEADER: event_type,
            DELIVERY_HEADER: delivery_id,
            TIMESTAMP_HEADER: timestamp,
        }
        if self._secret is not None:
            headers[SIGNATURE_HEADER] = sign(self._secret, timestamp, body)
        request = urllib.request.Request(self._url, data=body, method="POST", headers=headers)
        try:
            with self._open(request, timeout=self._timeout) as response:
                status = int(response.status)
        except urllib.error.HTTPError as exc:
            status = exc.code
        except (urllib.error.URLError, TimeoutError, OSError, ValueError) as exc:
            logger.warning(
                "Webhook %s (%s) not reached (%s)", delivery_id, event_type, type(exc).__name__
            )
            return SendResult(
                "failed",
                None,
                f"The webhook endpoint could not be reached ({type(exc).__name__}). "
                "The record is saved locally; you can retry the delivery.",
            )
        if 200 <= status < 300:
            logger.info("Webhook %s (%s) accepted (HTTP %d)", delivery_id, event_type, status)
            return SendResult(
                "delivered",
                status,
                f"The webhook endpoint accepted the event (HTTP {status}). What happens next "
                "depends on that endpoint.",
            )
        logger.warning("Webhook %s (%s) refused (HTTP %d)", delivery_id, event_type, status)
        return SendResult(
            "failed",
            status,
            f"The webhook endpoint answered HTTP {status}, so the event was not accepted. "
            "The record is saved locally; you can retry the delivery.",
        )


def webhook_sender(settings: Settings) -> WebhookSender | None:
    if settings.integration_webhook_url is None:
        return None
    secret = settings.integration_webhook_secret
    return WebhookSender(
        settings.integration_webhook_url.get_secret_value(),
        secret.get_secret_value() if secret is not None else None,
    )


def new_event_id() -> str:
    return f"evt_{secrets.token_hex(8)}"


def queue_delivery(
    state: DemoStoreState,
    at: datetime,
    event_type: WebhookEventType,
    record_id: str | None,
    data: dict[str, object],
    *,
    configured: bool,
) -> WebhookDelivery:
    """Adds a delivery entry inside the caller's transaction (with the record it is about)."""
    event_id = new_event_id()
    delivery = WebhookDelivery(
        id=f"WHD-{state.next_delivery_seq:04d}",
        event_id=event_id,
        event_type=event_type,
        record_id=record_id,
        status="pending" if configured else "not_configured",
        attempts=0,
        http_status=None,
        detail="Waiting to be sent." if configured else NOT_CONFIGURED_DETAIL,
        created_at=at,
        last_attempt_at=None,
        payload={
            "id": event_id,
            "type": event_type,
            "created_at": at.isoformat(),
            "source": EVENT_SOURCE,
            "integration": "generic-webhook",
            "data": data,
        },
    )
    state.next_delivery_seq += 1
    state.webhook_deliveries.append(delivery)
    if len(state.webhook_deliveries) > MAX_DELIVERIES_KEPT:
        del state.webhook_deliveries[: len(state.webhook_deliveries) - MAX_DELIVERIES_KEPT]
    return delivery


class DeliveryNotFound(LookupError):
    pass


def attempt_delivery(
    store: DemoStore, sender: WebhookSender, delivery_id: str
) -> WebhookDeliveryView:
    """Sends one stored event once and saves the outcome. A delivered event is not resent."""
    state = store.snapshot()
    delivery = next((d for d in state.webhook_deliveries if d.id == delivery_id), None)
    if delivery is None:
        raise DeliveryNotFound(delivery_id)
    if delivery.status == "delivered":
        return delivery.view()

    result = sender.send(delivery.id, delivery.event_type, delivery.payload)

    def save(current: DemoStoreState) -> WebhookDeliveryView:
        stored = next((d for d in current.webhook_deliveries if d.id == delivery_id), None)
        if stored is None:
            raise DeliveryNotFound(delivery_id)
        now = store.clock()
        stored.status = result.status
        stored.http_status = result.http_status
        stored.detail = result.detail
        stored.attempts += 1
        stored.last_attempt_at = now
        append_audit(
            current,
            now,
            "webhook_delivery",
            f"Webhook {stored.event_type} for {stored.record_id or '-'}: {result.status}"
            + (f" (HTTP {result.http_status})" if result.http_status else ""),
            session_id=None,
            outcome=result.status,
            record_id=stored.record_id,
        )
        return stored.view()

    try:
        return store.transact(save)
    except DemoStoreError:
        logger.warning("Webhook %s outcome could not be saved in the demo store", delivery_id)
        raise


# --- Local mock receiver -------------------------------------------------------------------

ReceiverMode = Literal["accept", "fail"]
SignatureCheck = Literal["valid", "invalid", "missing", "not_checked"]
MAX_RECEIVED_EVENTS = 50


class ReceivedEvent(BaseModel):
    received_at: AwareDatetime
    event_id: str | None
    event_type: str | None
    delivery_id: str | None
    record_id: str | None
    signature: SignatureCheck
    accepted: bool
    http_status: int


class MockReceiver:
    """In-memory stand-in for an external webhook endpoint (lost on restart, by design)."""

    def __init__(self) -> None:
        self.mode: ReceiverMode = "accept"
        self._events: deque[ReceivedEvent] = deque(maxlen=MAX_RECEIVED_EVENTS)

    def events(self) -> list[ReceivedEvent]:
        return list(reversed(self._events))

    def receive(
        self,
        at: datetime,
        body: bytes,
        headers: dict[str, str],
        secret: str | None,
    ) -> ReceivedEvent:
        try:
            parsed = json.loads(body)
        except (ValueError, UnicodeDecodeError):
            parsed = None
        event = parsed if isinstance(parsed, dict) else {}
        data = event.get("data")
        record_id: object = None
        if isinstance(data, dict):
            nested = data.get("change") or data.get("ticket")
            if isinstance(nested, dict):
                record_id = nested.get("id")
        signature: SignatureCheck
        if secret is None:
            signature = "not_checked"
        elif SIGNATURE_HEADER.lower() not in headers:
            signature = "missing"
        else:
            ok = verify_signature(
                secret,
                headers.get(TIMESTAMP_HEADER.lower()),
                body,
                headers.get(SIGNATURE_HEADER.lower()),
            )
            signature = "valid" if ok else "invalid"
        accepted = self.mode == "accept" and signature in ("valid", "not_checked")
        status = 200 if accepted else (401 if signature in ("invalid", "missing") else 503)
        received = ReceivedEvent(
            received_at=at,
            event_id=_str_or_none(event.get("id")),
            event_type=_str_or_none(event.get("type")),
            delivery_id=headers.get(DELIVERY_HEADER.lower()),
            record_id=_str_or_none(record_id),
            signature=signature,
            accepted=accepted,
            http_status=status,
        )
        self._events.append(received)
        return received


def _str_or_none(value: object) -> str | None:
    return value[:80] if isinstance(value, str) else None
