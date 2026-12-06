"""Saving dispatches, dispatch status changes, new tickets and escalation decisions in the local
demo store.

Every write is re-checked here against everything already saved (and any installed reference
records, which only tests have; ``services/reference_data.py``), with the same rules as the frontend (``lib/domain/{dispatches,tickets,supervisor}.ts``), so a stale
tab or a hand-made request cannot save an impossible change. The record and its webhook
delivery entry are saved in one transaction; sending the webhook happens afterwards
(``services/webhooks.py``), so a delivery failure never loses the record.
"""

import re
from datetime import datetime, timedelta

from app.schemas.actions import DemoStoreState
from app.schemas.operations import (
    MAX_DISPATCH_NOTE_LENGTH,
    MAX_ESCALATION_NOTE_LENGTH,
    MAX_TICKET_SUBJECT_LENGTH,
    MAX_TICKET_SUMMARY_LENGTH,
    DispatchChangeRecord,
    DispatchChangeRequest,
    DispatchCreateRequest,
    DispatchDestination,
    DispatchRecord,
    DispatchStatus,
    EscalationDecisionRecord,
    EscalationDecisionRequest,
    EscalationStatus,
    RecordSource,
    TicketCreateRequest,
    TicketRecord,
    WebhookDelivery,
)
from app.services.demo_store import DemoStore, append_audit
from app.services.reference_data import (
    ReferenceDispatch,
    ReferenceEscalation,
    can_deliver,
    can_handle_tickets,
    can_supervise,
    current_time,
    customer_directory,
    effective_time,
    member_name,
    member_role,
    reference,
)
from app.services.webhooks import queue_delivery

FIRST_CREATED_DISPATCH_NUMBER = 5001
"""Created dispatches are numbered DSP-5001 upwards."""

FIRST_CREATED_TICKET_NUMBER = 5001
"""Created tickets are numbered TKT-5001 upwards."""

ORDER_REF_PATTERN = re.compile(r"^SO-[A-Za-z0-9-]+$")

DISPATCH_TRANSITIONS: dict[DispatchStatus, tuple[DispatchStatus, ...]] = {
    "scheduled": ("packed", "cancelled"),
    "packed": ("in-transit", "cancelled"),
    "in-transit": ("delivered",),
    "delivered": (),
    "cancelled": (),
}
STATUS_LABELS: dict[DispatchStatus, str] = {
    "scheduled": "scheduled",
    "packed": "packed",
    "in-transit": "in transit",
    "delivered": "delivered",
    "cancelled": "cancelled",
}


class OperationRejected(ValueError):
    """The request breaks a rule. ``conflict``: valid once, but the record has moved on."""

    def __init__(self, reasons: list[str], *, conflict: bool = False, missing: bool = False):
        super().__init__("; ".join(reasons))
        self.reasons = reasons
        self.conflict = conflict
        self.missing = missing


def normalize_text(value: str) -> str:
    return " ".join(value.split())


def known_product_ids(state: DemoStoreState) -> set[str]:
    return {p.id for p in reference().products} | {p.id for p in state.products}


def _find_dispatch(
    state: DemoStoreState, dispatch_id: str
) -> ReferenceDispatch | DispatchRecord | None:
    known = reference().dispatches.get(dispatch_id)
    if known is not None:
        return known
    return next((d for d in state.dispatches if d.id == dispatch_id), None)


def current_dispatch_status(state: DemoStoreState, dispatch_id: str) -> DispatchStatus | None:
    record = _find_dispatch(state, dispatch_id)
    if record is None:
        return None
    status = record.status
    for change in state.dispatch_changes:
        if change.dispatch_id == dispatch_id:
            status = change.new_status
    return status


def create_dispatch(
    store: DemoStore,
    request: DispatchCreateRequest,
    *,
    webhook_configured: bool,
    source: RecordSource = "web",
) -> tuple[DispatchRecord, WebhookDelivery]:
    def change(state: DemoStoreState) -> tuple[DispatchRecord, WebhookDelivery]:
        now = store.clock()
        customers = customer_directory(state)
        reasons: list[str] = []
        customer = customers.get(request.customer_id)
        if customer is None:
            reasons.append("Choose a saved customer, or add the customer first.")

        order_ref = normalize_text(request.order_ref) if request.order_ref else None
        if order_ref is not None and not ORDER_REF_PATTERN.match(order_ref):
            reasons.append("Order reference must start with SO- (for example, SO-5001).")

        product_ids = known_product_ids(state)
        seen_products: set[str] = set()
        for item in request.items:
            if item.product_id not in product_ids:
                reasons.append(f"Product {item.product_id} is not in the inventory.")
            elif item.product_id in seen_products:
                reasons.append(f"Product {item.product_id} is listed more than once.")
            seen_products.add(item.product_id)

        if request.assignee_id is not None and not can_deliver(request.assignee_id):
            reasons.append("Choose a delivery team member, or leave delivery staff unassigned.")

        city = (
            normalize_text(request.destination_city)
            if request.destination_city
            else (customer.city if customer else "")
        )
        state_name = (
            normalize_text(request.destination_state)
            if request.destination_state
            else (customer.state if customer else "")
        )
        if not any(ch.isalnum() for ch in city):
            reasons.append("Enter a destination city.")
        if not any(ch.isalnum() for ch in state_name):
            reasons.append("Enter a destination state.")

        created_at = effective_time(now)
        scheduled_for = request.scheduled_for or (created_at + timedelta(hours=1))
        expected_by = request.expected_by or (scheduled_for + timedelta(hours=4))
        if expected_by < scheduled_for:
            reasons.append("Promised delivery time must be on or after the scheduled time.")

        if reasons:
            raise OperationRejected(reasons)
        assert customer is not None

        number = FIRST_CREATED_DISPATCH_NUMBER + state.next_dispatch_seq - 1
        state.next_dispatch_seq += 1
        dispatch = DispatchRecord(
            id=f"DSP-{number}",
            order_ref=order_ref or f"SO-{number}",
            customer_id=request.customer_id,
            destination=DispatchDestination(city=city, state=state_name),
            items=list(request.items),
            status="scheduled",
            assignee_id=request.assignee_id,
            created_at=created_at,
            scheduled_for=scheduled_for,
            expected_by=expected_by,
            updated_at=created_at,
            recorded_at=now,
            source=source,
        )
        state.dispatches.append(dispatch)
        delivery = queue_delivery(
            state,
            now,
            "dispatch.created",
            dispatch.id,
            {
                "dispatch": dispatch.model_dump(mode="json"),
                "customer": {"id": dispatch.customer_id, "name": customer.name},
            },
            configured=webhook_configured,
        )
        append_audit(
            state,
            now,
            "dispatch_created",
            f"{dispatch.id} ({dispatch.order_ref}) for {dispatch.customer_id}",
            session_id=None,
            record_id=dispatch.id,
        )
        return dispatch, delivery

    return store.transact(change)


def save_dispatch_change(
    store: DemoStore,
    request: DispatchChangeRequest,
    *,
    webhook_configured: bool,
    source: RecordSource = "web",
) -> tuple[DispatchChangeRecord, WebhookDelivery]:
    return store.transact(
        lambda state: apply_dispatch_change(
            state, request, now=store.clock(), webhook_configured=webhook_configured, source=source
        )
    )


def dispatch_change_problems(state: DemoStoreState, request: DispatchChangeRequest) -> list[str]:
    """Why the change cannot be saved. Raises for a missing dispatch or one that moved on."""
    record_src = _find_dispatch(state, request.dispatch_id)
    current = current_dispatch_status(state, request.dispatch_id)
    if record_src is None or current is None:
        raise OperationRejected(
            [f"Dispatch {request.dispatch_id} was not found."], missing=True
        )
    if current != request.previous_status:
        raise OperationRejected(
            [
                f"{record_src.id} is now {STATUS_LABELS[current]}, not "
                f"{STATUS_LABELS[request.previous_status]}: it was changed elsewhere. "
                "Reload the page and try again."
            ],
            conflict=True,
        )
    reasons: list[str] = []
    new = request.new_status
    if new == current:
        reasons.append(f"It is already {STATUS_LABELS[current]}.")
    elif new not in DISPATCH_TRANSITIONS[current]:
        reasons.append(
            f"A {STATUS_LABELS[current]} dispatch cannot be marked {STATUS_LABELS[new]}."
        )
    elif new == "in-transit" and not can_deliver(record_src.assignee_id):
        reasons.append("Assign a delivery team member before marking it in transit.")
    if record_src.updated_at > current_time():
        reasons.append("This dispatch was last updated after the current time.")
    note = normalize_text(request.reason)
    if new == "cancelled" and not note:
        reasons.append("Enter a reason for cancelling this dispatch.")
    if len(note) > MAX_DISPATCH_NOTE_LENGTH:
        reasons.append(f"Shorten the note to {MAX_DISPATCH_NOTE_LENGTH} characters or fewer.")
    return reasons


def apply_dispatch_change(
    state: DemoStoreState,
    request: DispatchChangeRequest,
    *,
    now: datetime,
    webhook_configured: bool,
    source: RecordSource = "web",
    session_id: str | None = None,
) -> tuple[DispatchChangeRecord, WebhookDelivery]:
    """Re-checks and saves one status change inside the caller's transaction."""
    reasons = dispatch_change_problems(state, request)
    if reasons:
        raise OperationRejected(reasons)
    record_src = _find_dispatch(state, request.dispatch_id)
    current = current_dispatch_status(state, request.dispatch_id)
    assert record_src is not None and current is not None
    note = normalize_text(request.reason)
    sequence = len(state.dispatch_changes) + 1
    record = DispatchChangeRecord(
        id=f"DSC-{sequence:04d}",
        sequence=sequence,
        dispatch_id=record_src.id,
        order_ref=record_src.order_ref,
        previous_status=current,
        new_status=request.new_status,
        reason=note or None,
        effective_at=effective_time(now),
        recorded_at=now,
        source=source,
    )
    state.dispatch_changes.append(record)
    delivery = queue_delivery(
        state,
        now,
        "dispatch.status_changed",
        record.id,
        {
            "change": record.model_dump(mode="json"),
            "dispatch": {
                "id": record_src.id,
                "order_ref": record_src.order_ref,
                "customer_id": record_src.customer_id,
            },
        },
        configured=webhook_configured,
    )
    append_audit(
        state,
        now,
        "dispatch_status_saved",
        f"{record_src.id} {current} → {request.new_status}",
        session_id=session_id,
        record_id=record.id,
    )
    return record, delivery


def create_ticket(
    store: DemoStore,
    request: TicketCreateRequest,
    *,
    webhook_configured: bool,
    source: RecordSource = "web",
) -> tuple[TicketRecord, WebhookDelivery]:
    reasons = ticket_field_problems(request)
    if reasons:
        raise OperationRejected(reasons)
    return store.transact(
        lambda state: apply_ticket(
            state, request, now=store.clock(), webhook_configured=webhook_configured, source=source
        )
    )


def ticket_field_problems(request: TicketCreateRequest) -> list[str]:
    """Problems with the ticket's own fields (not the saved state)."""
    subject = normalize_text(request.subject)
    summary = normalize_text(request.summary)
    reasons: list[str] = []
    if not any(ch.isalnum() for ch in subject):
        reasons.append("Enter a subject.")
    elif len(subject) > MAX_TICKET_SUBJECT_LENGTH:
        reasons.append(f"Shorten the subject to {MAX_TICKET_SUBJECT_LENGTH} characters or fewer.")
    if not any(ch.isalnum() for ch in summary):
        reasons.append("Describe the issue.")
    elif len(summary) > MAX_TICKET_SUMMARY_LENGTH:
        reasons.append(
            f"Shorten the description to {MAX_TICKET_SUMMARY_LENGTH} characters or fewer."
        )
    if request.assignee_id is not None and not can_handle_tickets(request.assignee_id):
        reasons.append("The owner must be a support team member or a supervisor.")
    return reasons


def ticket_link_problems(state: DemoStoreState, request: TicketCreateRequest) -> list[str]:
    if request.customer_id not in customer_directory(state):
        return ["Choose a saved customer, or add the customer first."]
    if request.dispatch_id is None:
        return []
    dispatch = _find_dispatch(state, request.dispatch_id)
    if dispatch is None:
        return [f"Dispatch {request.dispatch_id} was not found."]
    if dispatch.customer_id != request.customer_id:
        return [f"Dispatch {dispatch.id} belongs to a different customer."]
    return []


def apply_ticket(
    state: DemoStoreState,
    request: TicketCreateRequest,
    *,
    now: datetime,
    webhook_configured: bool,
    source: RecordSource = "web",
    session_id: str | None = None,
) -> tuple[TicketRecord, WebhookDelivery]:
    """Re-checks and saves one new ticket inside the caller's transaction."""
    reasons = ticket_field_problems(request) + ticket_link_problems(state, request)
    if reasons:
        raise OperationRejected(reasons)
    number = FIRST_CREATED_TICKET_NUMBER + state.next_ticket_seq - 1
    state.next_ticket_seq += 1
    ticket = TicketRecord(
        id=f"TKT-{number}",
        customer_id=request.customer_id,
        subject=normalize_text(request.subject),
        summary=normalize_text(request.summary),
        category=request.category,
        priority=request.priority,
        channel=request.channel,
        language=request.language,
        assignee_id=request.assignee_id,
        dispatch_id=request.dispatch_id,
        created_at=effective_time(now),
        recorded_at=now,
        source=source,
    )
    state.tickets.append(ticket)
    delivery = queue_delivery(
        state,
        now,
        "ticket.created",
        ticket.id,
        {
            "ticket": ticket.model_dump(mode="json"),
            "customer": {
                "id": ticket.customer_id,
                "name": customer_directory(state)[ticket.customer_id].name,
            },
        },
        configured=webhook_configured,
    )
    append_audit(
        state,
        now,
        "ticket_created",
        f"{ticket.id} ({ticket.priority}, {ticket.category}) for {ticket.customer_id}",
        session_id=session_id,
        record_id=ticket.id,
    )
    return ticket, delivery


# --- Escalation decisions (frontend lib/domain/supervisor.ts) ---

ESCALATION_TRANSITIONS: dict[EscalationStatus, tuple[EscalationStatus, ...]] = {
    "pending": ("acknowledged", "resolved", "dismissed"),
    "acknowledged": ("resolved", "dismissed"),
    "resolved": (),
    "dismissed": (),
}
FINAL_ESCALATION_STATUSES: tuple[EscalationStatus, ...] = ("resolved", "dismissed")


def current_escalation_status(state: DemoStoreState, escalation_id: str) -> EscalationStatus | None:
    known = reference().escalations.get(escalation_id)
    if known is None:
        return None
    status = known.status
    for decision in state.escalation_decisions:
        if decision.escalation_id == escalation_id:
            status = decision.new_status
    return status


def latest_escalation_note(state: DemoStoreState, escalation_id: str) -> str | None:
    known = reference().escalations.get(escalation_id)
    note = known.resolution_note if known else None
    for decision in state.escalation_decisions:
        if decision.escalation_id == escalation_id and decision.new_status in (
            FINAL_ESCALATION_STATUSES
        ):
            note = decision.note
    return note


def escalation_authority(
    escalation: ReferenceEscalation, actor_id: str
) -> OperationRejected | str | None:
    """``None`` (own decision), the supervisor decided for, or why the actor may not decide."""
    name = member_name(actor_id)
    if name is None:
        return OperationRejected([f"{actor_id} is not in the team, so they cannot decide."])
    if not can_supervise(actor_id):
        return OperationRejected(
            [f"{name} cannot decide escalations. Only the owner and the operations manager do."]
        )
    if actor_id == escalation.supervisor_id:
        return None
    if member_role(actor_id) == "owner":
        return escalation.supervisor_id
    return OperationRejected(
        [
            f"{name} can decide only escalations assigned to them. This one is assigned to "
            f"{member_name(escalation.supervisor_id) or escalation.supervisor_id}."
        ]
    )


def escalation_decision_problems(
    state: DemoStoreState, request: EscalationDecisionRequest
) -> list[str]:
    """Why the decision cannot be saved. Raises for a missing escalation or one that moved on."""
    escalation = reference().escalations.get(request.escalation_id)
    current = current_escalation_status(state, request.escalation_id)
    if escalation is None or current is None:
        raise OperationRejected(
            [f"Escalation {request.escalation_id} was not found."], missing=True
        )
    if current != request.previous_status:
        raise OperationRejected(
            [
                f"{escalation.id} is now {current}, not {request.previous_status}: it was decided "
                "elsewhere. Reload and try again."
            ],
            conflict=True,
        )
    reasons: list[str] = []
    authority = escalation_authority(escalation, request.actor_id)
    if isinstance(authority, OperationRejected):
        reasons.extend(authority.reasons)
    new = request.decision
    if new == current:
        reasons.append(f"It is already {current}.")
    elif current in FINAL_ESCALATION_STATUSES:
        reasons.append(f"{current.capitalize()} escalations are final: no further decision.")
    elif new not in ESCALATION_TRANSITIONS[current]:
        reasons.append(f"It is {current}. An escalation never returns to pending.")
    latest = max(
        t for t in (escalation.created_at, escalation.updated_at, escalation.closed_at) if t
    )
    if latest > current_time():
        reasons.append("This escalation was last updated after the current time.")
    note = normalize_text(request.note)
    if new == "resolved" and not note:
        reasons.append("Enter a resolution note: what was decided.")
    elif new == "dismissed" and not note:
        reasons.append("Enter a reason for dismissing this escalation.")
    if len(note) > MAX_ESCALATION_NOTE_LENGTH:
        reasons.append(f"Shorten the note to {MAX_ESCALATION_NOTE_LENGTH} characters or fewer.")
    return reasons


def apply_escalation_decision(
    state: DemoStoreState,
    request: EscalationDecisionRequest,
    *,
    now: datetime,
    source: RecordSource = "web",
    session_id: str | None = None,
) -> EscalationDecisionRecord:
    """Re-checks and saves one escalation decision inside the caller's transaction."""
    reasons = escalation_decision_problems(state, request)
    if reasons:
        raise OperationRejected(reasons)
    escalation = reference().escalations[request.escalation_id]
    authority = escalation_authority(escalation, request.actor_id)
    assert not isinstance(authority, OperationRejected)
    note = normalize_text(request.note)
    sequence = len(state.escalation_decisions) + 1
    record = EscalationDecisionRecord(
        id=f"ESD-{sequence:04d}",
        sequence=sequence,
        escalation_id=escalation.id,
        previous_status=request.previous_status,
        new_status=request.decision,
        decided_by=request.actor_id,
        on_behalf_of=authority,
        note=note or None,
        effective_at=effective_time(now),
        recorded_at=now,
        source=source,
        session_id=session_id,
    )
    state.escalation_decisions.append(record)
    append_audit(
        state,
        now,
        "escalation_decided",
        f"{escalation.id} {request.previous_status} → {request.decision}",
        session_id=session_id,
        record_id=record.id,
    )
    return record


def save_escalation_decision(
    store: DemoStore, request: EscalationDecisionRequest, *, source: RecordSource = "web"
) -> EscalationDecisionRecord:
    return store.transact(
        lambda state: apply_escalation_decision(state, request, now=store.clock(), source=source)
    )
