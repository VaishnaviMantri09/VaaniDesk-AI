"""Workflows: reorder requests and out-of-stock reports (simulated, local demo store only)."""

from datetime import datetime

import pytest

from app.schemas.actions import (
    DemoStoreState,
    ProposalInvalidInput,
    ProposalRejected,
    ProposalUnsupported,
)
from app.services.action_rules import ActionNoLongerValid
from app.services.demo_store import IST
from app.services.field_updates import (
    StockUpdatePlan,
    commit_stock_update,
    current_products,
    plan_stock_update,
)
from app.services.workflows import (
    PROPOSE_WORKFLOW_TOOL,
    WORKFLOW_NAMES,
    WorkflowPlan,
    commit_workflow,
    plan_workflow,
)

AT = datetime(2026, 12, 5, 11, 0, tzinfo=IST)


def _plan(state: DemoStoreState, **arguments: object) -> WorkflowPlan:
    result = plan_workflow(arguments, current_products(state), state)
    assert isinstance(result, WorkflowPlan), result
    return result


def _commit(state: DemoStoreState, plan: WorkflowPlan) -> None:
    commit_workflow(
        state, plan, at=AT, session_id="S-1", confirmed_via="button", confirmation_text=None
    )


def test_tool_name_and_registry() -> None:
    assert PROPOSE_WORKFLOW_TOOL == "propose_workflow"
    assert WORKFLOW_NAMES == ("reorder_request", "report_out_of_stock")


def test_reorder_request_readback_and_record() -> None:
    state = DemoStoreState()
    plan = _plan(state, workflow="reorder_request", product="PRD-003", quantity=100)

    assert plan.readback() == (
        "Raise a reorder request for 100 coils of Copper wire 4 sq mm FR, 90 m coil "
        "(WC-CU40-90). Current stock is 18 coils (low stock), reorder level 20 coils."
    )
    _commit(state, plan)

    run = state.workflow_runs[0]
    assert run.id == "WF-0001"
    assert run.execution == "simulated"
    assert run.quantity == 100
    assert "No supplier or purchasing system was contacted." in run.effects


def test_reorder_needs_a_quantity() -> None:
    result = plan_workflow(
        {"workflow": "reorder_request", "product": "PRD-003"},
        current_products(DemoStoreState()),
        DemoStoreState(),
    )

    assert isinstance(result, ProposalRejected)
    assert result.reasons == ["How many coils to order?"]


def test_a_second_reorder_for_the_same_product_is_refused() -> None:
    state = DemoStoreState()
    _commit(state, _plan(state, workflow="reorder_request", product="PRD-003", quantity=100))

    again = plan_workflow(
        {"workflow": "reorder_request", "product": "PRD-003", "quantity": 50},
        current_products(state),
        state,
    )

    assert isinstance(again, ProposalRejected)
    assert "WF-0001" in again.reasons[0]


def test_double_yes_cannot_double_order() -> None:
    state = DemoStoreState()
    first = _plan(state, workflow="reorder_request", product="PRD-003", quantity=100)
    second = _plan(state, workflow="reorder_request", product="PRD-003", quantity=100)
    _commit(state, first)

    with pytest.raises(ActionNoLongerValid):
        _commit(state, second)

    assert len(state.workflow_runs) == 1


def test_out_of_stock_report_only_for_zero_stock() -> None:
    state = DemoStoreState()
    plan = _plan(state, workflow="report_out_of_stock", product="PRD-001")
    refused = plan_workflow(
        {"workflow": "report_out_of_stock", "product": "PRD-002"}, current_products(state), state
    )

    assert plan.quantity is None
    assert plan.readback().startswith("Report Copper wire 1.5 sq mm FR, 90 m coil (WC-CU15-90)")
    assert isinstance(refused, ProposalRejected)
    assert "not out of stock" in refused.reasons[0]


def test_out_of_stock_report_uses_stock_after_field_updates() -> None:
    state = DemoStoreState()
    issue = plan_stock_update(
        {"product": "PRD-002", "adjustment": "issued", "quantity": 64, "reason": "site order"},
        current_products(state),
    )
    assert isinstance(issue, StockUpdatePlan)
    commit_stock_update(
        state, issue, at=AT, session_id="S-1", confirmed_via="voice", confirmation_text="yes"
    )

    plan = _plan(state, workflow="report_out_of_stock", product="PRD-002")
    _commit(state, plan)

    assert state.workflow_runs[0].effects[-1] == "No message was sent to anyone."


@pytest.mark.parametrize("name", ["Reorder Request", "reorder-request", " REORDER_REQUEST "])
def test_workflow_names_are_normalised(name: str) -> None:
    plan = _plan(DemoStoreState(), workflow=name, product="PRD-003", quantity=5)

    assert plan.workflow == "reorder_request"


def test_unknown_workflow_lists_the_supported_ones() -> None:
    state = DemoStoreState()
    result = plan_workflow(
        {"workflow": "email_supplier", "product": "PRD-003"}, current_products(state), state
    )

    assert isinstance(result, ProposalUnsupported)
    assert result.supported == list(WORKFLOW_NAMES)


@pytest.mark.parametrize(
    "arguments",
    [
        {"workflow": "reorder_request", "product": "PRD-003", "quantity": 0},
        {"workflow": "", "product": "PRD-003"},
        {"workflow": "reorder_request"},
        {"workflow": "reorder_request", "product": "PRD-003", "quantity": 5, "extra": 1},
    ],
)
def test_invalid_arguments(arguments: dict[str, object]) -> None:
    state = DemoStoreState()

    assert isinstance(
        plan_workflow(arguments, current_products(state), state), ProposalInvalidInput
    )
