"""Field updates: validation and read-back (no writes), then commit with a fresh re-check."""

from datetime import datetime

import pytest

from app.schemas.actions import (
    DemoStoreState,
    ProposalAmbiguous,
    ProposalInvalidInput,
    ProposalNotFound,
    ProposalRejected,
)
from app.services.action_rules import ActionNoLongerValid, format_count
from app.services.demo_store import IST
from app.services.field_updates import (
    PROPOSE_STOCK_UPDATE_TOOL,
    StockUpdatePlan,
    commit_stock_update,
    current_products,
    plan_stock_update,
)
from app.services.inventory_data import SAMPLE_PRODUCTS

AT = datetime(2026, 12, 5, 11, 0, tzinfo=IST)


def _args(**overrides: object) -> dict[str, object]:
    base: dict[str, object] = {
        "product": "PRD-002",  # 64 coils, reorder level 40
        "adjustment": "received",
        "quantity": 20,
        "reason": "supplier delivery",
    }
    return {**base, **overrides}


def _plan(state: DemoStoreState | None = None, **overrides: object) -> StockUpdatePlan:
    result = plan_stock_update(_args(**overrides), current_products(state or DemoStoreState()))
    assert isinstance(result, StockUpdatePlan), result
    return result


def _commit(state: DemoStoreState, plan: StockUpdatePlan) -> None:
    commit_stock_update(
        state, plan, at=AT, session_id="S-1", confirmed_via="voice", confirmation_text="yes"
    )


def test_tool_name() -> None:
    assert PROPOSE_STOCK_UPDATE_TOOL == "propose_stock_update"


@pytest.mark.parametrize(
    ("adjustment", "quantity", "resulting"),
    [("received", 20, 84), ("issued", 64, 0), ("correction", 50, 50), ("correction", 0, 0)],
)
def test_resulting_quantity(adjustment: str, quantity: int, resulting: int) -> None:
    plan = _plan(adjustment=adjustment, quantity=quantity)

    assert (plan.previous_qty, plan.resulting_qty) == (64, resulting)


def test_readback_states_the_change_and_status() -> None:
    plan = _plan(adjustment="issued", quantity=30, reason="  site   order  ")

    assert plan.reason == "site order"
    assert plan.readback() == (
        "Record stock issued: 30 coils of Copper wire 2.5 sq mm FR, 90 m coil (WC-CU25-90). "
        "Stock goes from 64 coils to 34 coils. Status changes from in stock to low stock. "
        "Reason: site order."
    )


def test_readback_for_a_count_uses_singular_units() -> None:
    plan = _plan(product="LED bulb 9 W", adjustment="correction", quantity=1, reason="count")

    assert plan.readback().startswith("Record a stock count of 1 piece for LED bulb 9 W")


@pytest.mark.parametrize(
    ("overrides", "expected"),
    [
        ({"quantity": 0}, "at least 1"),
        ({"adjustment": "issued", "quantity": 65}, "Only 64 coils in stock"),
        ({"product": "PRD-001", "adjustment": "issued", "quantity": 1}, "out of stock"),
        ({"adjustment": "correction", "quantity": 64}, "already 64 coils"),
        ({"reason": "   "}, "A reason is needed"),
        ({"reason": "x" * 201}, "200 characters or fewer"),
    ],
)
def test_rule_breaks_are_rejected_with_reasons(overrides: dict[str, object], expected: str) -> None:
    result = plan_stock_update(_args(**overrides), SAMPLE_PRODUCTS)

    assert isinstance(result, ProposalRejected)
    assert any(expected in reason for reason in result.reasons), result.reasons


@pytest.mark.parametrize(
    "overrides",
    [
        {"quantity": -1},
        {"quantity": 100_001},
        {"quantity": "twenty"},
        {"adjustment": "stolen"},
        {"product": "--"},
        {"reason": "x" * 501},
        {"extra": True},
    ],
)
def test_invalid_arguments(overrides: dict[str, object]) -> None:
    assert isinstance(plan_stock_update(_args(**overrides), SAMPLE_PRODUCTS), ProposalInvalidInput)


def test_product_must_resolve_to_exactly_one() -> None:
    ambiguous = plan_stock_update(_args(product="copper wire"), SAMPLE_PRODUCTS)
    missing = plan_stock_update(_args(product="solar panel"), SAMPLE_PRODUCTS)

    assert isinstance(ambiguous, ProposalAmbiguous)
    assert [m.id for m in ambiguous.matches] == ["PRD-001", "PRD-002", "PRD-003"]
    assert isinstance(missing, ProposalNotFound)


def test_commit_appends_a_local_demo_record_and_later_lookups_see_it() -> None:
    state = DemoStoreState()
    _commit(state, _plan(adjustment="issued", quantity=30))

    record = state.stock_adjustments[0]
    assert record.id == "ADJ-0001"
    assert (record.previous_qty, record.resulting_qty) == (64, 34)
    assert (record.status_before, record.status_after) == ("in-stock", "low")
    assert record.execution == "local-demo"
    assert record.confirmation_text == "yes"

    updated = next(p for p in current_products(state) if p.id == "PRD-002")
    assert updated.available_qty == 34
    assert updated.updated_at == AT
    assert next(p for p in SAMPLE_PRODUCTS if p.id == "PRD-002").available_qty == 64


def test_commit_rechecks_against_stock_at_that_moment() -> None:
    state = DemoStoreState()
    first = _plan(state, adjustment="issued", quantity=60)
    second = _plan(state, adjustment="issued", quantity=10)  # valid when proposed
    _commit(state, first)

    with pytest.raises(ActionNoLongerValid) as caught:
        _commit(state, second)

    assert "Only 4 coils in stock" in caught.value.reasons[0]
    assert len(state.stock_adjustments) == 1


def test_commit_is_pinned_to_the_proposed_product() -> None:
    # Proposed by name; committed by ID, so the same product is updated.
    state = DemoStoreState()
    _commit(state, _plan(product="2.5 sq mm"))

    assert state.stock_adjustments[0].product_id == "PRD-002"


@pytest.mark.parametrize(
    ("value", "text"),
    [(0, "0"), (999, "999"), (1000, "1,000"), (100000, "1,00,000"), (12345678, "1,23,45,678")],
)
def test_format_count_uses_indian_grouping(value: int, text: str) -> None:
    assert format_count(value) == text
