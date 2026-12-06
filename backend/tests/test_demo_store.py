"""The local demo store: atomic JSON file, never overwrites what it cannot read."""

from datetime import datetime
from pathlib import Path

import pytest

from app.schemas.actions import DemoStoreState
from app.services.demo_store import IST, MAX_AUDIT_ENTRIES, DemoStore, DemoStoreError

AT = datetime(2026, 12, 5, 11, 0, tzinfo=IST)


@pytest.fixture
def store(tmp_path: Path) -> DemoStore:
    return DemoStore(tmp_path / "demo-data" / "store.json", clock=lambda: AT)


def test_missing_file_reads_as_empty_and_is_not_created(store: DemoStore) -> None:
    assert store.snapshot() == DemoStoreState()
    assert not store.path.parent.exists()


def test_first_write_creates_the_folder_with_a_gitignore(store: DemoStore) -> None:
    store.audit("session_started", "test", session_id="S-1")

    gitignore = store.path.parent / ".gitignore"
    assert gitignore.read_text(encoding="utf-8").splitlines()[-1] == "*"
    assert sorted(p.name for p in store.path.parent.iterdir()) == [".gitignore", "store.json"]


def test_audit_entries_are_numbered_and_saved(store: DemoStore) -> None:
    store.audit("session_started", "one", session_id="S-1")
    entry = store.audit("tool_call", "two", session_id="S-1", tool="check_product_stock")

    assert entry.seq == 2
    reloaded = DemoStore(store.path).snapshot()
    assert [(a.seq, a.event, a.summary) for a in reloaded.audit] == [
        (1, "session_started", "one"),
        (2, "tool_call", "two"),
    ]
    assert reloaded.audit[0].at == AT


def test_a_failed_change_saves_nothing(store: DemoStore) -> None:
    store.audit("session_started", "kept", session_id="S-1")

    def broken(state: DemoStoreState) -> None:
        state.next_audit_seq = 99
        raise RuntimeError("boom")

    with pytest.raises(RuntimeError):
        store.transact(broken)

    assert store.snapshot().next_audit_seq == 2


def test_a_damaged_file_is_reported_and_left_untouched(store: DemoStore) -> None:
    store.path.parent.mkdir(parents=True)
    store.path.write_text('{"version": 1, "audit": "not a list"}', encoding="utf-8")

    with pytest.raises(DemoStoreError, match="damaged"):
        store.snapshot()
    with pytest.raises(DemoStoreError):
        store.audit("session_started", "x", session_id=None)

    assert store.path.read_text(encoding="utf-8") == '{"version": 1, "audit": "not a list"}'


def test_no_temporary_file_is_left_behind(store: DemoStore) -> None:
    store.audit("session_started", "x", session_id=None)

    assert not any(p.name.endswith(".tmp") for p in store.path.parent.iterdir())


def test_audit_log_keeps_the_newest_entries(store: DemoStore) -> None:
    def fill(state: DemoStoreState) -> None:
        from app.services.demo_store import append_audit

        for n in range(MAX_AUDIT_ENTRIES + 5):
            append_audit(state, AT, "tool_call", f"call {n}", session_id="S-1")

    store.transact(fill)

    audit = store.snapshot().audit
    assert len(audit) == MAX_AUDIT_ENTRIES
    assert audit[0].seq == 6
    assert audit[-1].summary == f"call {MAX_AUDIT_ENTRIES + 4}"


def test_reset_clears_everything(store: DemoStore) -> None:
    store.audit("session_started", "x", session_id=None)
    store.reset()

    assert store.snapshot() == DemoStoreState()


def test_saved_conversations_from_older_files_are_dropped_and_the_rest_kept(
    store: DemoStore,
) -> None:
    # An older store file: session transcripts and a handoff with the conversation attached.
    store.audit("session_started", "live voice session (gemini)", session_id="LIVE-1")
    old = store.path.read_text(encoding="utf-8").rstrip().rstrip("}")
    handoff = (
        '{"id": "HO-0001", "reason": "refund", "intent": "refund", "urgency": "normal", '
        '"transcript": [{"turn": 1, "role": "user", "text": "secret words"}], '
        '"summary": "Handoff to a person: refund", "recorded_at": "2026-12-05T11:00:00+05:30", '
        '"session_id": "LIVE-1", "confirmed_via": "button", "confirmation_text": null, '
        '"delivery": {"destination": "local_queue", "status": "saved_locally", "detail": "x"}}'
    )
    session = (
        '{"id": "LIVE-1", "mode": "gemini", "transcript": '
        '[{"turn": 1, "role": "user", "text": "secret words"}]}'
    )
    store.path.write_text(
        f'{old}, "sessions": [{session}], "handoffs": [{handoff}]}}\n', encoding="utf-8"
    )

    state = store.snapshot()  # loads: nothing is written by a read
    assert [h.id for h in state.handoffs] == ["HO-0001"]
    assert [a.summary for a in state.audit] == ["live voice session (gemini)"]
    assert "secret words" in store.path.read_text(encoding="utf-8")

    store.audit("session_ended", "session ended: client_ended", session_id="LIVE-1")
    saved = store.path.read_text(encoding="utf-8")
    assert "secret words" not in saved
    assert '"sessions"' not in saved and '"transcript"' not in saved
    reloaded = DemoStore(store.path).snapshot()
    assert [h.id for h in reloaded.handoffs] == ["HO-0001"]
    assert [a.event for a in reloaded.audit] == ["session_started", "session_ended"]
