"""Cost and abuse limits for a deployed demo. Both are off for local development.

- **Billed session caps.** ``LIVE_VOICE_MAX_SESSIONS_PER_HOUR`` / ``_PER_DAY``: the most Gemini
  sessions that may start in any rolling hour / 24 hours, across every browser. The start times
  are saved in the demo store, so a restart or a scale-to-zero does not reset the count.
- **Wrong passcodes.** A client that sends ``MAX_FAILED_PASSCODES`` wrong passcodes within
  ``FAILED_PASSCODE_WINDOW_SECONDS`` is refused (HTTP 429) without its passcode being checked,
  until the oldest of those attempts is that old. Kept in memory: the service runs one instance.
"""

import math
import threading
import time
from collections import deque
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Literal

from app.core.config import Settings
from app.schemas.actions import DemoStoreState
from app.services.demo_store import DemoStore

HOUR = timedelta(hours=1)
DAY = timedelta(hours=24)

MAX_FAILED_PASSCODES = 10
FAILED_PASSCODE_WINDOW_SECONDS = 600.0
MAX_TRACKED_CLIENTS = 10_000
"""Beyond this many clients with recent failures, the oldest are forgotten (bounded memory)."""


@dataclass(frozen=True)
class SessionLimitReached:
    """No new billed session may start before ``retry_at``."""

    period: Literal["hour", "day"]
    cap: int
    retry_at: datetime
    now: datetime

    @property
    def message(self) -> str:
        minutes = max(1, math.ceil((self.retry_at - self.now).total_seconds() / 60))
        wait = (
            f"about {minutes} minute{'s' if minutes != 1 else ''}"
            if minutes < 120
            else f"about {round(minutes / 60)} hours"
        )
        return (
            f"This demo allows {self.cap} Gemini voice session{'s' if self.cap != 1 else ''} per "
            f"{self.period} to keep costs "
            f"down, and that limit is reached. Try again in {wait}."
        )


def session_caps_apply(settings: Settings) -> bool:
    """True when billed (Gemini) sessions are capped. The offline stand-in is free: never."""
    return settings.live_voice_mode == "gemini" and (
        settings.live_voice_max_sessions_per_hour is not None
        or settings.live_voice_max_sessions_per_day is not None
    )


def reserve_live_session(
    store: DemoStore, settings: Settings, now: datetime
) -> SessionLimitReached | None:
    """Counts a new billed session against the caps, or says why it may not start (then it is
    not counted). Raises ``DemoStoreError`` if the store cannot be read or written."""
    if not session_caps_apply(settings):
        return None
    caps: list[tuple[int, timedelta, Literal["hour", "day"]]] = []
    if settings.live_voice_max_sessions_per_hour is not None:
        caps.append((settings.live_voice_max_sessions_per_hour, HOUR, "hour"))
    if settings.live_voice_max_sessions_per_day is not None:
        caps.append((settings.live_voice_max_sessions_per_day, DAY, "day"))

    def reserve(state: DemoStoreState) -> SessionLimitReached | None:
        recent = sorted(started for started in state.live_session_starts if now - started < DAY)
        state.live_session_starts = recent
        reached: list[SessionLimitReached] = []
        for cap, window, period in caps:
            inside = [started for started in recent if now - started < window]
            if len(inside) >= cap:
                # A slot frees when enough of the oldest starts leave the window.
                reached.append(SessionLimitReached(period, cap, inside[-cap] + window, now))
        if reached:
            return max(reached, key=lambda limit: limit.retry_at)
        recent.append(now)
        return None

    return store.transact(reserve)


def client_address(settings: Settings, headers: Mapping[str, str], peer: str | None) -> str:
    """Who is asking, for the wrong-passcode limit. Deployed on Cloud Run, the peer is Google's
    front end, which appends the caller's address to ``X-Forwarded-For``; the last entry is the
    one a caller cannot forge (anything a caller sends comes before it)."""
    if settings.is_deployed:
        forwarded = headers.get("x-forwarded-for", "")
        last = forwarded.rsplit(",", 1)[-1].strip()
        if last:
            return last
    return peer or "unknown"


class PasscodeAttempts:
    """Recent wrong passcodes per client (see the module docstring)."""

    def __init__(
        self,
        limit: int = MAX_FAILED_PASSCODES,
        window_seconds: float = FAILED_PASSCODE_WINDOW_SECONDS,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._limit = limit
        self._window = window_seconds
        self._clock = clock
        self._failures: dict[str, deque[float]] = {}
        self._lock = threading.Lock()

    def retry_after(self, client: str) -> int | None:
        """Seconds until ``client`` may try a passcode again, or None if it may now."""
        with self._lock:
            failures = self._failures.get(client)
            if failures is None or len(failures) < self._limit:
                return None
            wait = failures[0] + self._window - self._clock()
            if wait <= 0:
                return None
            return max(1, math.ceil(wait))

    def record_failure(self, client: str) -> None:
        with self._lock:
            now = self._clock()
            failures = self._failures.pop(client, None) or deque(maxlen=self._limit)
            failures.append(now)
            self._failures[client] = failures  # re-inserted: the dict is oldest-first
            if len(self._failures) > MAX_TRACKED_CLIENTS:
                cutoff = now - self._window
                for key in [k for k, v in self._failures.items() if v[-1] <= cutoff]:
                    del self._failures[key]
                while len(self._failures) > MAX_TRACKED_CLIENTS:
                    del self._failures[next(iter(self._failures))]
