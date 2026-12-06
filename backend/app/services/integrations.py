"""Destinations outside the local demo store, behind one interface, each labelled honestly.

Only the **human handoff** has an outbound destination today:

- ``LocalHandoffQueue`` (the default): the handoff is saved in the local demo store and nothing
  else happens. Its records say "no one was contacted".
- ``WebhookHandoffDestination``: used only when ``HANDOFF_WEBHOOK_URL`` is set. It POSTs the
  handoff (reason, intent; no transcript) as JSON **once**, with a short timeout and no retries, so
  a slow or failing endpoint can never receive duplicates. Only an HTTP 2xx answer counts as
  ``delivered``, and even then the record says only that the webhook accepted it, not that a
  person read it. The URL may hold a token, so it is never logged.

Not implemented, because no test systems exist for them: ticketing, CRM, ERP, purchasing and
courier/dispatch systems. Reorder requests and out-of-stock reports stay local demo records
labelled ``simulated``; dispatch and ticket changes stay in the browser's simulation.
"""

import json
import logging
import urllib.error
import urllib.request
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any, Literal, Protocol

from app.core.config import Settings

logger = logging.getLogger(__name__)

DestinationKind = Literal["local_queue", "webhook"]
WEBHOOK_TIMEOUT_SECONDS = 5.0


@dataclass(frozen=True)
class DeliveryOutcome:
    status: Literal["saved_locally", "delivered", "failed"]
    detail: str


class HandoffDestination(Protocol):
    @property
    def kind(self) -> DestinationKind: ...

    @property
    def label(self) -> str: ...

    def deliver(self, payload: dict[str, object]) -> DeliveryOutcome: ...


class LocalHandoffQueue:
    """Deterministic local stand-in: the record in the demo store is the whole handoff."""

    kind: DestinationKind = "local_queue"
    label = "Local demo handoff queue (no one is contacted)"

    def deliver(self, payload: dict[str, object]) -> DeliveryOutcome:
        return DeliveryOutcome(
            "saved_locally",
            "Saved in the local demo handoff queue. No supervisor or person was contacted.",
        )


Opener = Callable[..., Any]


class WebhookHandoffDestination:
    """One POST to a configured URL. No retries."""

    kind: DestinationKind = "webhook"
    label = "Configured handoff webhook (HANDOFF_WEBHOOK_URL)"

    def __init__(
        self,
        url: str,
        *,
        timeout: float = WEBHOOK_TIMEOUT_SECONDS,
        opener: Opener = urllib.request.urlopen,
    ) -> None:
        self._url = url
        self._timeout = timeout
        self._open = opener

    def deliver(self, payload: dict[str, object]) -> DeliveryOutcome:
        request = urllib.request.Request(
            self._url,
            data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
            method="POST",
            headers={"Content-Type": "application/json", "User-Agent": "VaaniDesk-demo"},
        )
        try:
            with self._open(request, timeout=self._timeout) as response:
                status = int(response.status)
        except urllib.error.HTTPError as exc:
            status = exc.code
        except (urllib.error.URLError, TimeoutError, OSError, ValueError) as exc:
            logger.warning("Handoff webhook not reached (%s)", type(exc).__name__)
            return DeliveryOutcome(
                "failed",
                f"The handoff webhook could not be reached ({type(exc).__name__}), so nothing "
                "was sent. The handoff is saved locally only.",
            )
        if 200 <= status < 300:
            logger.info("Handoff webhook accepted the handoff (HTTP %d)", status)
            return DeliveryOutcome(
                "delivered",
                f"Sent to the configured handoff webhook, which accepted it (HTTP {status}). "
                "Whether a person sees it depends on that destination.",
            )
        logger.warning("Handoff webhook refused the handoff (HTTP %d)", status)
        return DeliveryOutcome(
            "failed",
            f"The handoff webhook answered HTTP {status}, so it was not accepted. The handoff "
            "is saved locally only.",
        )


def handoff_destination(settings: Settings) -> HandoffDestination:
    url = settings.handoff_webhook_url
    if url is None:
        return LocalHandoffQueue()
    return WebhookHandoffDestination(url.get_secret_value())
