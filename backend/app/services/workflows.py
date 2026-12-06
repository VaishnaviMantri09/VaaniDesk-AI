"""Operational workflows the assistant can start after explicit confirmation.

Each workflow is a **safe local demo action**: confirming one writes a record to the local demo
store and nothing else. No supplier, purchasing system or person is contacted, and every record
says so (``execution: "simulated"`` plus an ``effects`` list in plain words).

Supported workflows (both from KB-004, "Low-stock reorder procedure"):
- ``reorder_request``: raise a purchase request for a product and quantity. Refused while an
  earlier request for the same product is on record, so a repeated "yes" cannot double-order.
- ``report_out_of_stock``: report an out-of-stock product to the operations manager. Refused
  unless the product is out of stock right now (sample stock plus confirmed field updates).

Any other workflow name returns ``unsupported_workflow`` with the supported list.
"""

from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime
from typing import get_args

from pydantic import ValidationError

from app.schemas.actions import (
    MAX_REASON_LENGTH,
    ConfirmedVia,
    DemoStoreState,
    ProposalAmbiguous,
    ProposalInvalidInput,
    ProposalNotFound,
    ProposalRejected,
    ProposalUnsupported,
    WorkflowName,
    WorkflowRequest,
    WorkflowRunRecord,
)
from app.schemas.inventory import Product
from app.services.action_rules import (
    STATUS_WORDS,
    ActionNoLongerValid,
    describe_errors,
    normalize_text,
    product_label,
    quantity_text,
    resolve_product,
    unit_word,
)
from app.services.field_updates import current_products
from app.services.inventory import get_stock_status

PROPOSE_WORKFLOW_TOOL = "propose_workflow"

WORKFLOW_NAMES: tuple[WorkflowName, ...] = get_args(WorkflowName)

WORKFLOW_DESCRIPTIONS: dict[WorkflowName, str] = {
    "reorder_request": (
        "Raise a purchase (reorder) request for a product. Needs the product and the quantity "
        "to order. Recorded in the local demo store only; no supplier is contacted."
    ),
    "report_out_of_stock": (
        "Report a product that is out of stock to the operations manager. Only for products "
        "with zero stock. Placed in the local demo outbox only; no message is sent."
    ),
}

WorkflowProblem = (
    ProposalAmbiguous
    | ProposalNotFound
    | ProposalRejected
    | ProposalInvalidInput
    | ProposalUnsupported
)


@dataclass(frozen=True)
class WorkflowPlan:
    request: WorkflowRequest
    workflow: WorkflowName
    product: Product
    quantity: int | None
    note: str | None

    def readback(self) -> str:
        p = self.product
        stock = (
            f"Current stock is {quantity_text(p.available_qty, p.unit)} "
            f"({STATUS_WORDS[get_stock_status(p.available_qty, p.reorder_level)]}), "
            f"reorder level {quantity_text(p.reorder_level, p.unit)}."
        )
        note = f" Note: {self.note}." if self.note else ""
        if self.workflow == "reorder_request":
            assert self.quantity is not None
            return (
                f"Raise a reorder request for {quantity_text(self.quantity, p.unit)} of "
                f"{product_label(p)}. {stock}{note}"
            )
        return f"Report {product_label(p)} as out of stock to the operations manager. {stock}{note}"

    def details(self) -> dict[str, object]:
        return {
            "workflow": self.workflow,
            "product_id": self.product.id,
            "sku": self.product.sku,
            "product_name": self.product.name,
            "unit": self.product.unit,
            "quantity": self.quantity,
            "note": self.note,
            "available_qty": self.product.available_qty,
            "reorder_level": self.product.reorder_level,
        }


def plan_workflow(
    arguments: object, products: Sequence[Product], state: DemoStoreState
) -> WorkflowPlan | WorkflowProblem:
    """Validates a proposed workflow against current stock and earlier runs in ``state``."""
    try:
        request = WorkflowRequest.model_validate(arguments)
    except ValidationError as exc:
        return ProposalInvalidInput(errors=describe_errors(exc))

    workflow = _workflow_name(request.workflow)
    if workflow is None:
        return ProposalUnsupported(requested=request.workflow, supported=list(WORKFLOW_NAMES))

    resolved = resolve_product(request.product, products)
    if not isinstance(resolved, Product):
        return resolved
    product = resolved

    reasons: list[str] = []
    note = normalize_text(request.note) or None
    if note is not None and len(note) > MAX_REASON_LENGTH:
        reasons.append(
            f"The note must be {MAX_REASON_LENGTH} characters or fewer (it has {len(note)})."
        )

    if workflow == "reorder_request":
        if request.quantity is None:
            reasons.append(f"How many {unit_word(2, product.unit)} to order?")
        earlier = next(
            (
                run
                for run in state.workflow_runs
                if run.workflow == "reorder_request" and run.product_id == product.id
            ),
            None,
        )
        if earlier is not None:
            reasons.append(
                f"Reorder request {earlier.id} for {product.name} is already on record "
                f"({quantity_text(earlier.quantity or 0, product.unit)})."
            )
    else:
        if product.available_qty > 0:
            reasons.append(
                f"{product.name} has {quantity_text(product.available_qty, product.unit)} in "
                "stock, so it is not out of stock."
            )

    if reasons:
        return ProposalRejected(reasons=reasons)
    return WorkflowPlan(
        request=request,
        workflow=workflow,
        product=product,
        quantity=request.quantity if workflow == "reorder_request" else None,
        note=note,
    )


def commit_workflow(
    state: DemoStoreState,
    plan: WorkflowPlan,
    *,
    at: datetime,
    session_id: str,
    confirmed_via: ConfirmedVia,
    confirmation_text: str | None,
) -> WorkflowRunRecord:
    """Re-checks ``plan`` against ``state`` now, then records the run (local demo only)."""
    pinned = plan.request.model_copy(update={"product": plan.product.id})
    fresh = plan_workflow(pinned.model_dump(), current_products(state), state)
    if not isinstance(fresh, WorkflowPlan):
        raise ActionNoLongerValid(
            fresh.reasons
            if isinstance(fresh, ProposalRejected)
            else [f"The {plan.workflow} workflow can no longer run for {plan.product.name}."]
        )

    run_id = f"WF-{len(state.workflow_runs) + 1:04d}"
    p = fresh.product
    if fresh.workflow == "reorder_request":
        assert fresh.quantity is not None
        summary = f"Reorder request for {quantity_text(fresh.quantity, p.unit)} of {p.name}"
        effects = [
            f"Purchase request {run_id} recorded in the local demo store.",
            "No supplier or purchasing system was contacted.",
        ]
    else:
        summary = f"Out-of-stock report for {p.name} to the operations manager"
        effects = [
            f"Report {run_id} placed in the local demo outbox for the operations manager.",
            "No message was sent to anyone.",
        ]
    record = WorkflowRunRecord(
        id=run_id,
        workflow=fresh.workflow,
        product_id=p.id,
        sku=p.sku,
        product_name=p.name,
        quantity=fresh.quantity,
        note=fresh.note,
        summary=summary,
        effects=effects,
        recorded_at=at,
        session_id=session_id,
        confirmed_via=confirmed_via,
        confirmation_text=confirmation_text,
    )
    state.workflow_runs.append(record)
    return record


def _workflow_name(value: str) -> WorkflowName | None:
    key = value.strip().lower().replace("-", "_").replace(" ", "_")
    for name in WORKFLOW_NAMES:
        if key == name:
            return name
    return None
