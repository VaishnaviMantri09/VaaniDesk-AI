"""The local demo data store: one JSON file holding confirmed actions and the audit log.

- **Local only.** A file under ``backend/.demo-data/`` by default (``DEMO_STORE_PATH``). Its
  directory is created on first write together with a ``.gitignore`` that ignores everything in
  it, so demo data never shows up as a change to commit.
- **Atomic.** Each change runs inside one lock: read, validate, append, then write a temporary
  file and rename it over the old one. A crash leaves either the old or the new file.
- **Never overwrites what it cannot read.** A damaged file raises ``DemoStoreError``; the caller
  reports a tool error and the file is left for a person to inspect or reset.
- **Single process.** The lock is in-process, which suits the single-worker local demo.
- **No conversations.** Session transcripts are not stored. Older files that still hold them
  (a ``sessions`` list, a handoff's ``transcript``) load without them, and the next save writes
  the file back without them (``drop_conversation_records``).
"""

import json
import logging
import os
import threading
from collections.abc import Callable
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, TypeVar

from pydantic import ValidationError

from app.schemas.actions import AuditEntry, AuditEvent, DemoStoreState

logger = logging.getLogger(__name__)

IST = timezone(timedelta(hours=5, minutes=30), "IST")
MAX_AUDIT_ENTRIES = 500
"""Oldest audit entries are dropped beyond this many."""

T = TypeVar("T")


def ist_now() -> datetime:
    return datetime.now(IST)


class DemoStoreError(RuntimeError):
    """The store file could not be read or written. Nothing was changed."""


class DemoStore:
    def __init__(self, path: Path, clock: Callable[[], datetime] = ist_now) -> None:
        self.path = path
        self.clock = clock
        self._lock = threading.Lock()

    def snapshot(self) -> DemoStoreState:
        """A copy of the current contents (empty when the file does not exist yet)."""
        with self._lock:
            return self._load()

    def transact(self, change: Callable[[DemoStoreState], T]) -> T:
        """Runs ``change`` on the current contents and saves them only if it returns normally."""
        with self._lock:
            state = self._load()
            result = change(state)
            self._save(state)
            return result

    def audit(
        self,
        event: AuditEvent,
        summary: str,
        *,
        session_id: str | None,
        tool: str | None = None,
        outcome: str | None = None,
        action_id: str | None = None,
        record_id: str | None = None,
    ) -> AuditEntry:
        def append(state: DemoStoreState) -> AuditEntry:
            return append_audit(
                state,
                self.clock(),
                event,
                summary,
                session_id=session_id,
                tool=tool,
                outcome=outcome,
                action_id=action_id,
                record_id=record_id,
            )

        entry = self.transact(append)
        logger.info("audit #%d %s [%s] %s", entry.seq, event, session_id or "-", summary)
        return entry

    def reset(self) -> None:
        """Clears every record and the audit log."""
        with self._lock:
            self._save(DemoStoreState())

    def _load(self) -> DemoStoreState:
        try:
            raw = self.path.read_text(encoding="utf-8")
        except FileNotFoundError:
            return DemoStoreState()
        except OSError as exc:
            raise DemoStoreError(f"Cannot read the demo store at {self.path}: {exc}") from exc
        try:
            return DemoStoreState.model_validate_json(_without_conversations(raw))
        except ValidationError as exc:
            raise DemoStoreError(
                f"The demo store at {self.path} is damaged ({exc.error_count()} problems). "
                "It was left unchanged; reset it to start again."
            ) from exc

    def _save(self, state: DemoStoreState) -> None:
        try:
            self._ensure_directory()
            temporary = self.path.with_name(f".{self.path.name}.tmp")
            temporary.write_text(
                json.dumps(state.model_dump(mode="json"), ensure_ascii=False, indent=2) + "\n",
                encoding="utf-8",
            )
            os.replace(temporary, self.path)
        except OSError as exc:
            raise DemoStoreError(f"Cannot write the demo store at {self.path}: {exc}") from exc

    def _ensure_directory(self) -> None:
        directory = self.path.parent
        if directory.is_dir():
            return
        directory.mkdir(parents=True, exist_ok=True)
        (directory / ".gitignore").write_text(
            "# Local VaaniDesk demo data. Created automatically; never commit it.\n*\n",
            encoding="utf-8",
        )


def _without_conversations(raw: str) -> str:
    """The store file's text, minus any saved conversations an older version wrote. Text that is
    not a JSON object is returned as it is, for validation to report."""
    if '"sessions"' not in raw and '"transcript"' not in raw:
        return raw
    try:
        data = json.loads(raw)
    except ValueError:
        return raw
    if not isinstance(data, dict) or not drop_conversation_records(data):
        return raw
    return json.dumps(data, ensure_ascii=False)


def drop_conversation_records(data: dict[str, Any]) -> bool:
    """Removes saved conversations from raw store data, in place: the ``sessions`` list (session
    transcripts) and each handoff's ``transcript``. Everything else is left as it is. Returns
    True if anything was removed."""
    removed = data.pop("sessions", None) is not None
    handoffs = data.get("handoffs")
    if isinstance(handoffs, list):
        for handoff in handoffs:
            if isinstance(handoff, dict) and handoff.pop("transcript", None) is not None:
                removed = True
    return removed


def append_audit(
    state: DemoStoreState,
    at: datetime,
    event: AuditEvent,
    summary: str,
    *,
    session_id: str | None,
    tool: str | None = None,
    outcome: str | None = None,
    action_id: str | None = None,
    record_id: str | None = None,
) -> AuditEntry:
    """Appends one audit entry to ``state`` (inside a transaction) and returns it."""
    entry = AuditEntry(
        seq=state.next_audit_seq,
        at=at,
        session_id=session_id,
        event=event,
        summary=summary,
        tool=tool,
        outcome=outcome,
        action_id=action_id,
        record_id=record_id,
    )
    state.next_audit_seq += 1
    state.audit.append(entry)
    if len(state.audit) > MAX_AUDIT_ENTRIES:
        del state.audit[: len(state.audit) - MAX_AUDIT_ENTRIES]
    return entry
