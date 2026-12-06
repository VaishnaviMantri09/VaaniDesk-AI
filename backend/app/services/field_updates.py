"""Field updates: spoken stock updates (received, issued, counted) for the local demo store.

``plan_stock_update`` validates a ``propose_stock_update`` call and builds a read-back without
changing anything. ``commit_stock_update`` runs only after explicit confirmation: it re-checks the
plan against the stock as it stands at that moment and appends a record to the demo store.

The rules mirror the frontend's simulated stock adjustments (``validateStockAdjustment`` in
``frontend/src/lib/domain/inventory.ts``): whole quantities up to 1,00,000; received and issued
at least 1; issued at most the current stock; a count must differ from current stock; a reason
is required, at most 200 characters after whitespace is normalised.

``current_products`` applies the confirmed updates on top of each product's saved opening stock,
so a lookup after an update reports the new figure. The product records themselves never change.
"""

from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime

from pydantic import ValidationError

from app.schemas.actions import (
    MAX_REASON_LENGTH,
    AdjustmentType,
    ConfirmedVia,
    DemoStoreState,
    ProposalAmbiguous,
    ProposalInvalidInput,
    ProposalNotFound,
    ProposalRejected,
    StockAdjustmentRecord,
    StockUpdateRequest,
)
from app.schemas.inventory import Product, StockStatus
from app.services.action_rules import (
    STATUS_WORDS,
    ActionNoLongerValid,
    describe_errors,
    normalize_text,
    product_label,
    quantity_text,
    resolve_product,
)
from app.services.inventory import get_stock_status
from app.services.reference_data import reference

PROPOSE_STOCK_UPDATE_TOOL = "propose_stock_update"

StockUpdateProblem = ProposalAmbiguous | ProposalNotFound | ProposalRejected | ProposalInvalidInput


@dataclass(frozen=True)
class StockUpdatePlan:
    request: StockUpdateRequest
    product: Product
    adjustment: AdjustmentType
    quantity: int
    reason: str
    previous_qty: int
    resulting_qty: int
    status_before: StockStatus
    status_after: StockStatus

    def readback(self) -> str:
        unit = self.product.unit
        label = product_label(self.product)
        if self.adjustment == "correction":
            action = f"Record a stock count of {quantity_text(self.quantity, unit)} for {label}."
        else:
            action = (
                f"Record stock {self.adjustment}: {quantity_text(self.quantity, unit)} of {label}."
            )
        change = (
            f" Stock goes from {quantity_text(self.previous_qty, unit)} "
            f"to {quantity_text(self.resulting_qty, unit)}."
        )
        status = (
            f" Status changes from {STATUS_WORDS[self.status_before]} "
            f"to {STATUS_WORDS[self.status_after]}."
            if self.status_before != self.status_after
            else ""
        )
        return f"{action}{change}{status} Reason: {self.reason}."

    def details(self) -> dict[str, object]:
        return {
            "product_id": self.product.id,
            "sku": self.product.sku,
            "product_name": self.product.name,
            "unit": self.product.unit,
            "adjustment": self.adjustment,
            "quantity": self.quantity,
            "reason": self.reason,
            "previous_qty": self.previous_qty,
            "resulting_qty": self.resulting_qty,
            "status_before": self.status_before,
            "status_after": self.status_after,
        }


def resulting_quantity(current: int, adjustment: AdjustmentType, quantity: int) -> int:
    if adjustment == "received":
        return current + quantity
    if adjustment == "issued":
        return current - quantity
    return quantity


def current_products(
    state: DemoStoreState, products: Sequence[Product] | None = None
) -> tuple[Product, ...]:
    """Every known product (``products``, or the reference products followed by the ones saved in
    the store) with every confirmed update applied, in record order."""
    if products is None:
        products = (*reference().products, *state.products)
    by_id = {p.id: p for p in products}
    for record in state.stock_adjustments:
        product = by_id.get(record.product_id)
        if product is None:
            continue
        by_id[product.id] = product.model_copy(
            update={
                "available_qty": resulting_quantity(
                    product.available_qty, record.adjustment, record.quantity
                ),
                "updated_at": record.recorded_at,
            }
        )
    return tuple(by_id[p.id] for p in products)


def plan_stock_update(
    arguments: object, products: Sequence[Product]
) -> StockUpdatePlan | StockUpdateProblem:
    """Validates a proposed update against ``products`` (pass ``current_products``)."""
    try:
        request = StockUpdateRequest.model_validate(arguments)
    except ValidationError as exc:
        return ProposalInvalidInput(errors=describe_errors(exc))

    resolved = resolve_product(request.product, products)
    if not isinstance(resolved, Product):
        return resolved
    product = resolved

    reasons: list[str] = []
    qty = request.quantity
    stock = quantity_text(product.available_qty, product.unit)
    if request.adjustment != "correction" and qty == 0:
        reasons.append("The quantity must be at least 1.")
    elif request.adjustment == "issued" and qty > product.available_qty:
        reasons.append(
            f"{product.name} is out of stock, so nothing can be issued."
            if product.available_qty == 0
            else f"Only {stock} in stock, so at most {product.available_qty} can be issued."
        )
    elif request.adjustment == "correction" and qty == product.available_qty:
        reasons.append(f"Current stock is already {stock}; a count must differ from it.")

    reason = normalize_text(request.reason)
    if not reason:
        reasons.append(
            "A reason is needed for this update, for example 'supplier delivery' or "
            "'monthly count'."
        )
    elif len(reason) > MAX_REASON_LENGTH:
        reasons.append(
            f"The reason must be {MAX_REASON_LENGTH} characters or fewer (it has {len(reason)})."
        )

    if reasons:
        return ProposalRejected(reasons=reasons)

    resulting = resulting_quantity(product.available_qty, request.adjustment, qty)
    return StockUpdatePlan(
        request=request,
        product=product,
        adjustment=request.adjustment,
        quantity=qty,
        reason=reason,
        previous_qty=product.available_qty,
        resulting_qty=resulting,
        status_before=get_stock_status(product.available_qty, product.reorder_level),
        status_after=get_stock_status(resulting, product.reorder_level),
    )


def commit_stock_update(
    state: DemoStoreState,
    plan: StockUpdatePlan,
    *,
    at: datetime,
    session_id: str,
    confirmed_via: ConfirmedVia,
    confirmation_text: str | None,
) -> StockAdjustmentRecord:
    """Re-checks ``plan`` against the stock in ``state`` now, then appends the record.

    Raises ``ActionNoLongerValid`` (nothing appended) if the stock changed so that the update
    breaks a rule, e.g. another update issued the stock in the meantime.
    """
    pinned = plan.request.model_copy(update={"product": plan.product.id})
    fresh = plan_stock_update(pinned.model_dump(), current_products(state))
    if not isinstance(fresh, StockUpdatePlan):
        raise ActionNoLongerValid(
            fresh.reasons
            if isinstance(fresh, ProposalRejected)
            else [f"{plan.product.name} can no longer be updated."]
        )
    record = StockAdjustmentRecord(
        id=f"ADJ-{len(state.stock_adjustments) + 1:04d}",
        product_id=fresh.product.id,
        sku=fresh.product.sku,
        product_name=fresh.product.name,
        unit=fresh.product.unit,
        adjustment=fresh.adjustment,
        quantity=fresh.quantity,
        reason=fresh.reason,
        previous_qty=fresh.previous_qty,
        resulting_qty=fresh.resulting_qty,
        status_before=fresh.status_before,
        status_after=fresh.status_after,
        recorded_at=at,
        session_id=session_id,
        confirmed_via=confirmed_via,
        confirmation_text=confirmation_text,
    )
    state.stock_adjustments.append(record)
    return record
