"""The assistant toolbox: read tools, write proposals, and the confirmation gate."""

from collections.abc import Iterator
from datetime import datetime, timedelta
from itertools import count
from pathlib import Path

import pytest
from pydantic import BaseModel

from app.schemas.actions import (
    ActionCancelled,
    ActionExecuted,
    ActionExpired,
    ActionFailed,
    HandoffRequest,
    NoPendingAction,
    StockUpdateRequest,
    WorkflowRequest,
)
from app.schemas.inventory import StockCheckRequest
from app.schemas.knowledge import DocumentSearchRequest
from app.services.assistant_tools import (
    CANCEL_PENDING_ACTION_TOOL,
    CONFIRM_PENDING_ACTION_TOOL,
    PENDING_ACTION_TTL,
    TOOL_DECLARATIONS,
    AssistantToolbox,
)
from app.services.demo_store import IST, DemoStore
from app.services.operations_tools import (
    DispatchUpdateRequest,
    EscalationDecisionToolRequest,
    FindDispatchesRequest,
    FindEscalationsRequest,
    FindTicketsRequest,
    TicketRequest,
)

START = datetime(2026, 12, 5, 11, 0, tzinfo=IST)

RECEIVE_20 = {
    "product": "PRD-002",
    "adjustment": "received",
    "quantity": 20,
    "reason": "supplier delivery",
}


class Clock:
    def __init__(self) -> None:
        self.now = START

    def __call__(self) -> datetime:
        return self.now


@pytest.fixture
def clock() -> Clock:
    return Clock()


@pytest.fixture
def store(tmp_path: Path, clock: Clock) -> DemoStore:
    return DemoStore(tmp_path / "store.json", clock=clock)


@pytest.fixture
def toolbox(store: DemoStore) -> Iterator[AssistantToolbox]:
    ids = count(1)
    box = AssistantToolbox(store, "S-1", new_action_id=lambda: f"ACT-{next(ids)}")
    box.start("test session")
    yield box


def _say(box: AssistantToolbox, words: str) -> None:
    box.begin_user_turn()
    box.add_user_transcript(words)


def _propose(box: AssistantToolbox, arguments: dict[str, object] | None = None) -> str:
    _say(box, "twenty coils of 2.5 copper wire came in from the supplier")
    result = box.call_tool("propose_stock_update", arguments or RECEIVE_20)
    assert result["outcome"] == "needs_confirmation", result
    return str(result["action_id"])


def _confirm(box: AssistantToolbox, action_id: str) -> dict[str, object]:
    return box.call_tool(CONFIRM_PENDING_ACTION_TOOL, {"action_id": action_id})


def _stock(box: AssistantToolbox, query: str = "PRD-002") -> int:
    result = box.call_tool("check_product_stock", {"query": query})
    product = result["product"]
    assert isinstance(product, dict)
    return int(product["available_qty"])


# --- Read tools ---


def test_read_tools_answer_at_once(toolbox: AssistantToolbox) -> None:
    assert _stock(toolbox) == 64
    found = toolbox.call_tool("search_company_documents", {"question": "return damaged goods"})
    assert found["outcome"] == "found"
    assert toolbox.pending is None


def test_unknown_tool_is_an_error_result(toolbox: AssistantToolbox) -> None:
    assert toolbox.call_tool("delete_everything", {}) == {
        "outcome": "error",
        "message": "Unknown tool 'delete_everything'.",
    }


# --- Proposals change nothing ---


def test_a_proposal_writes_nothing(toolbox: AssistantToolbox, store: DemoStore) -> None:
    _propose(toolbox)

    assert toolbox.pending is not None
    assert store.snapshot().stock_adjustments == []
    assert _stock(toolbox) == 64


def test_a_rejected_proposal_holds_nothing(toolbox: AssistantToolbox) -> None:
    result = toolbox.call_tool("propose_stock_update", {**RECEIVE_20, "quantity": 0})

    assert result["outcome"] == "rejected"
    assert toolbox.pending is None


# --- The confirmation gate ---


def test_a_clear_yes_after_the_readback_executes(
    toolbox: AssistantToolbox, store: DemoStore
) -> None:
    action_id = _propose(toolbox)
    _say(toolbox, "Haan, kar do.")

    result = _confirm(toolbox, action_id)

    assert result["outcome"] == "executed"
    assert result["record_id"] == "ADJ-0001"
    assert result["execution"] == "local-demo"
    assert result["confirmed_via"] == "voice"
    assert toolbox.pending is None
    assert _stock(toolbox) == 84
    record = store.snapshot().stock_adjustments[0]
    assert (record.confirmed_via, record.confirmation_text) == ("voice", "Haan, kar do.")


def test_the_model_cannot_confirm_without_a_reply(toolbox: AssistantToolbox) -> None:
    action_id = _propose(toolbox)

    result = _confirm(toolbox, action_id)

    assert result["outcome"] == "not_confirmed"
    assert result["reason"] == "no_reply_heard"
    assert toolbox.pending is not None
    assert _stock(toolbox) == 64


def test_words_from_the_request_turn_do_not_count(toolbox: AssistantToolbox) -> None:
    # "yes" said in the same turn as the request came before the read-back.
    _say(toolbox, "add twenty coils, supplier delivery, yes confirm it")
    result = toolbox.call_tool("propose_stock_update", RECEIVE_20)
    toolbox.add_user_transcript(" yes")  # a late transcript chunk of the same turn

    assert _confirm(toolbox, str(result["action_id"]))["outcome"] == "not_confirmed"


def test_an_unclear_reply_keeps_the_action_pending(toolbox: AssistantToolbox) -> None:
    action_id = _propose(toolbox)
    _say(toolbox, "yes but make it 30")

    result = _confirm(toolbox, action_id)

    assert result["outcome"] == "not_confirmed"
    assert result["reason"] == "unclear_reply"
    assert "20 coils" in str(result["readback"])
    _say(toolbox, "yes")
    assert _confirm(toolbox, action_id)["outcome"] == "executed"


def test_only_the_latest_reply_counts(toolbox: AssistantToolbox) -> None:
    action_id = _propose(toolbox)
    _say(toolbox, "wait")
    _say(toolbox, "okay, go ahead")

    assert _confirm(toolbox, action_id)["outcome"] == "executed"


def test_a_no_cancels_even_when_the_model_calls_confirm(toolbox: AssistantToolbox) -> None:
    action_id = _propose(toolbox)
    _say(toolbox, "नको")

    result = _confirm(toolbox, action_id)

    assert result == {"outcome": "cancelled", "action_id": action_id, "reason": "user_declined"}
    assert toolbox.pending is None
    assert _stock(toolbox) == 64


def test_cancel_tool(toolbox: AssistantToolbox) -> None:
    action_id = _propose(toolbox)

    result = toolbox.call_tool(CANCEL_PENDING_ACTION_TOOL, {"action_id": action_id})

    assert result["outcome"] == "cancelled"
    assert toolbox.pending is None


def test_wrong_action_id_executes_nothing(toolbox: AssistantToolbox) -> None:
    action_id = _propose(toolbox)
    _say(toolbox, "yes")

    result = _confirm(toolbox, "ACT-999")

    assert result == {
        "outcome": "no_pending_action",
        "requested_action_id": "ACT-999",
        "pending_action_id": action_id,
    }
    assert _stock(toolbox) == 64


def test_confirm_with_bad_arguments(toolbox: AssistantToolbox) -> None:
    _propose(toolbox)

    assert toolbox.call_tool(CONFIRM_PENDING_ACTION_TOOL, {})["outcome"] == "invalid_input"
    assert toolbox.call_tool(CONFIRM_PENDING_ACTION_TOOL, None)["outcome"] == "invalid_input"
    assert toolbox.pending is not None


def test_a_confirmed_action_cannot_run_twice(toolbox: AssistantToolbox) -> None:
    action_id = _propose(toolbox)
    _say(toolbox, "yes")
    _confirm(toolbox, action_id)

    assert _confirm(toolbox, action_id)["outcome"] == "no_pending_action"
    assert _stock(toolbox) == 84


def test_a_new_proposal_replaces_the_pending_one(toolbox: AssistantToolbox) -> None:
    first = _propose(toolbox)
    result = toolbox.call_tool("propose_stock_update", {**RECEIVE_20, "quantity": 30})
    _say(toolbox, "yes")

    assert result["replaces_action_id"] == first
    assert _confirm(toolbox, first)["outcome"] == "no_pending_action"
    assert _confirm(toolbox, str(result["action_id"]))["outcome"] == "executed"
    assert _stock(toolbox) == 94


def test_an_action_expires(toolbox: AssistantToolbox, clock: Clock) -> None:
    action_id = _propose(toolbox)
    _say(toolbox, "yes")
    clock.now += PENDING_ACTION_TTL

    assert _confirm(toolbox, action_id) == {"outcome": "expired", "action_id": action_id}
    assert toolbox.pending is None
    assert _stock(toolbox) == 64


def test_expire_if_due(toolbox: AssistantToolbox, clock: Clock) -> None:
    action_id = _propose(toolbox)
    clock.now += PENDING_ACTION_TTL - timedelta(seconds=1)
    assert toolbox.expire_if_due() is None

    clock.now += timedelta(seconds=1)
    assert toolbox.expire_if_due() == ActionExpired(action_id=action_id)
    assert toolbox.expire_if_due() is None


# --- The on-screen buttons ---


def test_confirm_button_executes_without_spoken_words(
    toolbox: AssistantToolbox, store: DemoStore
) -> None:
    action_id = _propose(toolbox)

    result = toolbox.confirm_from_button(action_id)

    assert isinstance(result, ActionExecuted)
    assert result.confirmed_via == "button"
    assert store.snapshot().stock_adjustments[0].confirmation_text is None


def test_buttons_need_the_current_action_id(toolbox: AssistantToolbox) -> None:
    action_id = _propose(toolbox)

    assert isinstance(toolbox.confirm_from_button("ACT-999"), NoPendingAction)
    assert isinstance(toolbox.cancel_from_button(action_id), ActionCancelled)
    assert isinstance(toolbox.confirm_from_button(action_id), NoPendingAction)


# --- Commit-time re-check and the end of a session ---


def test_commit_rechecks_against_another_sessions_update(store: DemoStore) -> None:
    ids = count(1)
    first = AssistantToolbox(store, "S-1", new_action_id=lambda: f"A-{next(ids)}")
    second = AssistantToolbox(store, "S-2", new_action_id=lambda: f"B-{next(ids)}")
    issue_all = {**RECEIVE_20, "adjustment": "issued", "quantity": 60}
    a = _propose(first, issue_all)
    b = _propose(second, issue_all)
    _say(first, "yes")
    _say(second, "yes")

    assert _confirm(first, a)["outcome"] == "executed"
    failed = _confirm(second, b)

    assert failed["outcome"] == "failed"
    assert "Only 4 coils in stock" in str(failed["reasons"])
    assert len(store.snapshot().stock_adjustments) == 1


def test_workflow_through_the_gate(toolbox: AssistantToolbox, store: DemoStore) -> None:
    _say(toolbox, "raise a reorder for 4 sq mm wire, 100 coils")
    result = toolbox.call_tool(
        "propose_workflow", {"workflow": "reorder_request", "product": "PRD-003", "quantity": 100}
    )
    _say(toolbox, "yes please")

    executed = _confirm(toolbox, str(result["action_id"]))

    assert executed["outcome"] == "executed"
    assert executed["kind"] == "workflow"
    assert executed["execution"] == "simulated"
    assert store.snapshot().workflow_runs[0].id == executed["record_id"]


def test_ending_the_session_cancels_the_pending_action(
    toolbox: AssistantToolbox, store: DemoStore
) -> None:
    action_id = _propose(toolbox)

    cancelled = toolbox.end("closed")

    assert cancelled == ActionCancelled(action_id=action_id, reason="session_ended")
    assert store.snapshot().stock_adjustments == []
    assert store.snapshot().audit[-1].event == "session_ended"


def test_the_audit_trail_records_each_step(toolbox: AssistantToolbox, store: DemoStore) -> None:
    action_id = _propose(toolbox)
    _confirm(toolbox, action_id)
    _say(toolbox, "yes")
    _confirm(toolbox, action_id)

    events = [(a.event, a.action_id) for a in store.snapshot().audit if a.event != "tool_call"]
    assert events == [
        ("session_started", None),
        ("action_proposed", action_id),
        ("action_confirmation_unclear", action_id),
        ("action_executed", action_id),
    ]
    executed = store.snapshot().audit[-2]
    assert (executed.event, executed.record_id) == ("action_executed", "ADJ-0001")


def test_a_broken_store_gives_an_error_result_and_writes_nothing(
    toolbox: AssistantToolbox, store: DemoStore
) -> None:
    action_id = _propose(toolbox)
    _say(toolbox, "yes")
    store.path.write_text("{ not json", encoding="utf-8")

    assert _confirm(toolbox, action_id) == ActionFailed(
        action_id=action_id,
        reasons=["The local demo store could not be saved, so nothing was recorded."],
    ).model_dump(mode="json")
    assert toolbox.call_tool("check_product_stock", {"query": "PRD-002"})["outcome"] == "error"
    assert store.path.read_text(encoding="utf-8") == "{ not json"


# --- Declarations sent to the model ---


def test_declarations_match_the_argument_models() -> None:
    models: dict[str, type[BaseModel]] = {
        "check_product_stock": StockCheckRequest,
        "search_company_documents": DocumentSearchRequest,
        "propose_stock_update": StockUpdateRequest,
        "propose_workflow": WorkflowRequest,
        "propose_handoff": HandoffRequest,
        "find_dispatches": FindDispatchesRequest,
        "propose_dispatch_update": DispatchUpdateRequest,
        "find_tickets": FindTicketsRequest,
        "propose_ticket": TicketRequest,
        "find_escalations": FindEscalationsRequest,
        "propose_escalation_decision": EscalationDecisionToolRequest,
    }
    declared = {d.name: d.parameters for d in TOOL_DECLARATIONS}

    assert set(declared) == {*models, CONFIRM_PENDING_ACTION_TOOL, CANCEL_PENDING_ACTION_TOOL}
    for name, model in models.items():
        properties = declared[name]["properties"]
        assert isinstance(properties, dict)
        assert set(properties) == set(model.model_fields), name
        required = {f for f, info in model.model_fields.items() if info.is_required()}
        declared_required = declared[name].get("required", [])
        assert isinstance(declared_required, list)
        assert set(declared_required) == required, name
