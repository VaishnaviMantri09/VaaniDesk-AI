"""Voice tools for dispatches, support tickets and escalations.

Read-only lookups answer at once: ``find_dispatches``, ``find_tickets``, ``find_escalations``.
Writes follow the same two steps as stock updates (``assistant_tools.AssistantToolbox``): a
``propose_*`` tool validates and returns a read-back, and only the user's own clear yes (or the
Confirm button) commits it, re-checked inside the store transaction with the same rules the web
pages use (``services/operations.py``):

- ``propose_dispatch_update``: move a dispatch to packed, in transit, delivered or cancelled.
- ``propose_ticket``: raise a support ticket for a customer (channel ``voice-assistant``).
- ``propose_escalation_decision``: acknowledge, resolve or dismiss an escalation, decided in the
  name of the signed-in member (the owner), on behalf of the assigned supervisor.

Spoken references are forgiving: "DSP 1045", "1045", "SO-0423", "ESC 31", "escalation 31" and
customer names said loosely (a misspelt or partial name) are resolved here, and Devanagari digits
are accepted. Tool arguments are English; replies are spoken in the session language by the model.
"""

import re
import unicodedata
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime
from difflib import SequenceMatcher
from typing import Annotated, ClassVar, Literal

from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator

from app.schemas.actions import ActionKind, DemoStoreState, ProposalInvalidInput, ProposalRejected
from app.schemas.live import LiveLanguage
from app.schemas.operations import (
    DispatchChangeRequest,
    DispatchRecord,
    DispatchStatus,
    EscalationDecision,
    EscalationDecisionRequest,
    EscalationStatus,
    Priority,
    TicketCategory,
    TicketCreateRequest,
    TicketStatus,
    WebhookDelivery,
)
from app.services.action_rules import ActionNoLongerValid, describe_errors
from app.services.operations import (
    DISPATCH_TRANSITIONS,
    ESCALATION_TRANSITIONS,
    STATUS_LABELS,
    OperationRejected,
    apply_dispatch_change,
    apply_escalation_decision,
    apply_ticket,
    current_dispatch_status,
    current_escalation_status,
    dispatch_change_problems,
    escalation_authority,
    escalation_decision_problems,
    latest_escalation_note,
    ticket_field_problems,
    ticket_link_problems,
)
from app.services.reference_data import (
    OWNER_ID,
    ReferenceDispatch,
    ReferenceEscalation,
    current_time,
    customer_directory,
    member_name,
    member_role,
    reference,
)

FIND_DISPATCHES_TOOL = "find_dispatches"
PROPOSE_DISPATCH_UPDATE_TOOL = "propose_dispatch_update"
FIND_TICKETS_TOOL = "find_tickets"
PROPOSE_TICKET_TOOL = "propose_ticket"
FIND_ESCALATIONS_TOOL = "find_escalations"
PROPOSE_ESCALATION_DECISION_TOOL = "propose_escalation_decision"

MAX_LISTED = 10
"""Most records one lookup returns (the total is always given)."""

ACTIVE_DISPATCH: tuple[DispatchStatus, ...] = ("scheduled", "packed", "in-transit")
OPEN_TICKET: tuple[TicketStatus, ...] = ("open", "in-progress", "waiting-on-customer")
OPEN_ESCALATION: tuple[EscalationStatus, ...] = ("pending", "acknowledged")

DECISION_VERBS: dict[EscalationDecision, str] = {
    "acknowledged": "Acknowledge",
    "resolved": "Resolve",
    "dismissed": "Dismiss",
}
DECISION_WORDS: dict[str, EscalationDecision] = {
    "acknowledge": "acknowledged",
    "acknowledged": "acknowledged",
    "resolve": "resolved",
    "resolved": "resolved",
    "solve": "resolved",
    "close": "resolved",
    "dismiss": "dismissed",
    "dismissed": "dismissed",
    "reject": "dismissed",
}
ROLE_LABELS = {
    "owner": "owner",
    "operations-manager": "operations manager",
    "warehouse": "warehouse",
    "delivery": "delivery",
    "support": "support",
}

Text = Annotated[str, Field(max_length=2000)]
OptionalText = Annotated[str | None, Field(max_length=2000)]


# --- Spoken references ---


def ascii_digits(text: str) -> str:
    """Any script's digits as ASCII digits: "१०४५" -> "1045"."""
    return "".join(str(unicodedata.digit(ch)) if ch.isdigit() else ch for ch in text)


def _number(text: str) -> int | None:
    match = re.search(r"\d+", ascii_digits(text))
    return int(match.group()) if match else None


def blank_to_none(value: object) -> object:
    return None if isinstance(value, str) and not value.strip() else value


def _when(value: datetime) -> str:
    hour = value.hour % 12 or 12
    return f"{value.day} {value:%b} {hour}:{value:%M} {'am' if value.hour < 12 else 'pm'}"


_CUSTOMER_FILLER = frozenset(
    "the a an customer client party for of from to sir ji shop store company co and m s ms "
    "pvt ltd private limited".split()
)


def _words(text: str) -> list[str]:
    return re.findall(r"[a-z0-9]+", ascii_digits(text).lower())


def _term_matches(term: str, token: str) -> bool:
    if term == token:
        return True
    if len(term) >= 3 and len(token) >= 3 and (token.startswith(term) or term.startswith(token)):
        return True
    return len(term) >= 4 and SequenceMatcher(None, term, token).ratio() >= 0.8


@dataclass(frozen=True)
class CustomerMatch:
    found: str | None
    candidates: list[str]


def resolve_customer(query: str, state: DemoStoreState | None = None) -> CustomerMatch:
    """One customer ID, or the candidates to ask about. Accepts IDs, names and contact names.
    Searches the customers saved in ``state`` (and any reference customers)."""
    customers = customer_directory(state)
    number = _number(query)
    if number is not None and re.search(r"cus", query, re.I):
        for customer_id in (f"CUS-{number:03d}", f"CUS-{number:04d}"):
            if customer_id in customers:
                return CustomerMatch(customer_id, [])
    terms = [w for w in _words(query) if w not in _CUSTOMER_FILLER]
    if not terms or not customers:
        return CustomerMatch(None, list(customers))
    scores: dict[str, int] = {}
    for customer_id, customer in customers.items():
        tokens = _words(f"{customer.name} {customer.contact_name}")
        scores[customer_id] = sum(any(_term_matches(t, tok) for tok in tokens) for t in terms)
    full = [c for c, score in scores.items() if score == len(terms)]
    if len(full) == 1:
        return CustomerMatch(full[0], [])
    if full:
        return CustomerMatch(None, full)
    best = max(scores.values())
    top = [c for c, score in scores.items() if score == best]
    if best > 0 and len(top) == 1:
        return CustomerMatch(top[0], [])
    return CustomerMatch(None, top if best > 0 else list(customers))


def customer_name(customer_id: str, state: DemoStoreState | None = None) -> str:
    customer = customer_directory(state).get(customer_id)
    return customer.name if customer else customer_id


def customer_label(customer_id: str, state: DemoStoreState | None = None) -> str:
    return f"{customer_name(customer_id, state)} ({customer_id})"


def _customer_choices(ids: Sequence[str], state: DemoStoreState) -> list[dict[str, str]]:
    return [{"id": c, "name": customer_name(c, state)} for c in ids]


def _unknown_customer(query: str, match: CustomerMatch, state: DemoStoreState) -> dict[str, object]:
    if not match.candidates:
        return {
            "outcome": "no_customers",
            "query": query,
            "detail": "No customers are saved yet. Customers are added on the Dispatches or "
            "Tickets page.",
        }
    return {
        "outcome": "ambiguous_customer",
        "query": query,
        "customers": _customer_choices(match.candidates, state),
    }


# --- Dispatches ---

AnyDispatch = ReferenceDispatch | DispatchRecord


def _all_dispatches(state: DemoStoreState) -> list[AnyDispatch]:
    return [*reference().dispatches.values(), *state.dispatches]


def resolve_dispatch(state: DemoStoreState, reference: str) -> AnyDispatch | None:
    """A dispatch by its ID ("DSP-1045", "1045") or its order reference ("SO-0423", "423")."""
    number = _number(reference)
    if number is None:
        return None
    dispatches = _all_dispatches(state)
    by_id = next((d for d in dispatches if d.id == f"DSP-{number}"), None)
    by_order = next((d for d in dispatches if d.order_ref == f"SO-{number:04d}"), None)
    if re.search(r"\bso\b|so-|order", reference, re.I):
        return by_order or by_id
    return by_id or by_order


def _dispatch_city(dispatch: AnyDispatch) -> str:
    return dispatch.city if isinstance(dispatch, ReferenceDispatch) else dispatch.destination.city


def _member(member_id: str | None) -> str | None:
    return member_name(member_id)


def _open_escalations_about(state: DemoStoreState, kind: str, record_id: str) -> list[str]:
    return [
        e.id
        for e in reference().escalations.values()
        if e.source_kind == kind
        and e.source_id == record_id
        and current_escalation_status(state, e.id) in OPEN_ESCALATION
    ]


def dispatch_view(state: DemoStoreState, dispatch: AnyDispatch) -> dict[str, object]:
    status = current_dispatch_status(state, dispatch.id) or dispatch.status
    delayed = status in ACTIVE_DISPATCH and dispatch.expected_by < current_time()
    return {
        "id": dispatch.id,
        "order_ref": dispatch.order_ref,
        "customer": customer_label(dispatch.customer_id, state),
        "city": _dispatch_city(dispatch),
        "status": STATUS_LABELS[status],
        "delayed": delayed,
        "promised_by": _when(dispatch.expected_by),
        "delivery_person": _member(dispatch.assignee_id) or "not assigned",
        "can_change_to": [STATUS_LABELS[s] for s in DISPATCH_TRANSITIONS[status]],
        "open_escalations": _open_escalations_about(state, "dispatch", dispatch.id),
    }


DispatchFilter = Literal[
    "active", "delayed", "scheduled", "packed", "in-transit", "delivered", "cancelled", "all"
]


class FindDispatchesRequest(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid", str_strip_whitespace=True)

    dispatch: OptionalText = None
    customer: OptionalText = None
    status: DispatchFilter | None = None

    _blank = field_validator("dispatch", "customer", "status", mode="before")(blank_to_none)


def find_dispatches(arguments: object, state: DemoStoreState) -> dict[str, object]:
    try:
        request = FindDispatchesRequest.model_validate(arguments)
    except ValidationError as exc:
        return ProposalInvalidInput(errors=describe_errors(exc)).model_dump()
    if request.dispatch:
        found = resolve_dispatch(state, request.dispatch)
        if found is None:
            return {"outcome": "not_found", "query": request.dispatch}
        return {"outcome": "found", "total": 1, "dispatches": [dispatch_view(state, found)]}

    dispatches = _all_dispatches(state)
    if request.customer:
        customer = resolve_customer(request.customer, state)
        if customer.found is None:
            return _unknown_customer(request.customer, customer, state)
        dispatches = [d for d in dispatches if d.customer_id == customer.found]
    wanted = request.status or ("all" if request.customer else "active")
    views = [dispatch_view(state, d) for d in dispatches]
    if wanted == "active":
        views = [v for v in views if v["status"] in {STATUS_LABELS[s] for s in ACTIVE_DISPATCH}]
    elif wanted == "delayed":
        views = [v for v in views if v["delayed"]]
    elif wanted != "all":
        views = [v for v in views if v["status"] == STATUS_LABELS[wanted]]
    if not views:
        return {"outcome": "none", "filter": wanted}
    return {
        "outcome": "found",
        "filter": wanted,
        "total": len(views),
        "dispatches": views[:MAX_LISTED],
    }


class DispatchUpdateRequest(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid", str_strip_whitespace=True)

    dispatch: str = Field(min_length=1, max_length=60)
    new_status: Literal["packed", "in-transit", "delivered", "cancelled"]
    reason: OptionalText = None

    @field_validator("new_status", mode="before")
    @classmethod
    def _status_words(cls, value: object) -> object:
        if isinstance(value, str):
            word = value.strip().lower().replace("_", "-").replace(" ", "-")
            return {
                "in-transit": "in-transit",
                "transit": "in-transit",
                "dispatched": "in-transit",
                "canceled": "cancelled",
                "cancel": "cancelled",
                "deliver": "delivered",
                "pack": "packed",
            }.get(word, word)
        return value


@dataclass(frozen=True)
class DispatchUpdatePlan:
    kind: ClassVar[ActionKind] = "dispatch_update"
    dispatch_id: str
    order_ref: str
    customer_id: str
    customer_name: str
    city: str
    previous_status: DispatchStatus
    new_status: DispatchStatus
    reason: str
    delivery_person: str | None

    def readback(self) -> str:
        reason = f" Reason: {self.reason}." if self.reason else ""
        person = f" Delivery person: {self.delivery_person}." if self.delivery_person else ""
        return (
            f"Mark dispatch {self.dispatch_id} (order {self.order_ref}, "
            f"{self.customer_name}, {self.city}) as "
            f"{STATUS_LABELS[self.new_status]}. It is {STATUS_LABELS[self.previous_status]} now."
            f"{person}{reason}"
        )

    def details(self) -> dict[str, object]:
        return {
            "dispatch_id": self.dispatch_id,
            "order_ref": self.order_ref,
            "customer": f"{self.customer_name} ({self.customer_id})",
            "previous_status": self.previous_status,
            "new_status": self.new_status,
            "reason": self.reason or None,
        }

    def commit(self, state: DemoStoreState, ctx: "CommitContext") -> "Committed":
        record, delivery = apply_dispatch_change(
            state,
            DispatchChangeRequest(
                dispatch_id=self.dispatch_id,
                previous_status=self.previous_status,
                new_status=self.new_status,
                reason=self.reason,
            ),
            now=ctx.now,
            webhook_configured=ctx.webhook_configured,
            source="assistant",
            session_id=ctx.session_id,
        )
        return Committed(
            record_id=record.id,
            summary=(
                f"{self.dispatch_id} is now {STATUS_LABELS[self.new_status]} "
                f"(was {STATUS_LABELS[self.previous_status]})"
            ),
            effects=[
                f"Dispatch change {record.id} saved in the local store; the Dispatches page "
                "shows it after a reload.",
            ],
            delivery=delivery,
        )


def plan_dispatch_update(
    arguments: object, state: DemoStoreState
) -> DispatchUpdatePlan | ProposalInvalidInput | ProposalRejected | dict[str, object]:
    try:
        request = DispatchUpdateRequest.model_validate(arguments)
    except ValidationError as exc:
        return ProposalInvalidInput(errors=describe_errors(exc))
    dispatch = resolve_dispatch(state, request.dispatch)
    if dispatch is None:
        return {"outcome": "not_found", "query": request.dispatch}
    current = current_dispatch_status(state, dispatch.id)
    assert current is not None
    reason = " ".join((request.reason or "").split())
    try:
        problems = dispatch_change_problems(
            state,
            DispatchChangeRequest(
                dispatch_id=dispatch.id,
                previous_status=current,
                new_status=request.new_status,
                reason=reason,
            ),
        )
    except OperationRejected as exc:
        problems = exc.reasons
    if problems:
        if request.new_status == "cancelled" and not reason:
            problems = [*problems, "Ask the user why the dispatch is being cancelled."]
        return ProposalRejected(reasons=problems)
    return DispatchUpdatePlan(
        dispatch_id=dispatch.id,
        order_ref=dispatch.order_ref,
        customer_id=dispatch.customer_id,
        customer_name=customer_name(dispatch.customer_id, state),
        city=_dispatch_city(dispatch),
        previous_status=current,
        new_status=request.new_status,
        reason=reason,
        delivery_person=_member(dispatch.assignee_id),
    )


# --- Tickets ---

TicketFilter = Literal[
    "open", "all", "open-only", "in-progress", "waiting-on-customer", "resolved", "closed"
]


class FindTicketsRequest(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid", str_strip_whitespace=True)

    ticket: OptionalText = None
    customer: OptionalText = None
    status: TicketFilter | None = None

    _blank = field_validator("ticket", "customer", "status", mode="before")(blank_to_none)


def _ticket_rows(state: DemoStoreState) -> list[dict[str, object]]:
    rows: list[dict[str, object]] = [
        {
            "id": t.id,
            "customer_id": t.customer_id,
            "subject": t.subject,
            "category": t.category,
            "priority": t.priority,
            "status": t.status,
        }
        for t in reference().tickets.values()
    ]
    rows += [
        {
            "id": t.id,
            "customer_id": t.customer_id,
            "subject": t.subject,
            "category": t.category,
            "priority": t.priority,
            "status": t.status,
        }
        for t in state.tickets
    ]
    return rows


def _ticket_view(state: DemoStoreState, row: dict[str, object]) -> dict[str, object]:
    customer_id = str(row["customer_id"])
    view = {k: v for k, v in row.items() if k != "customer_id"}
    view["customer"] = customer_label(customer_id, state)
    view["open_escalations"] = _open_escalations_about(state, "ticket", str(row["id"]))
    return view


def find_tickets(arguments: object, state: DemoStoreState) -> dict[str, object]:
    try:
        request = FindTicketsRequest.model_validate(arguments)
    except ValidationError as exc:
        return ProposalInvalidInput(errors=describe_errors(exc)).model_dump()
    rows = _ticket_rows(state)
    if request.ticket:
        number = _number(request.ticket)
        row = next((r for r in rows if number is not None and r["id"] == f"TKT-{number}"), None)
        if row is None:
            return {"outcome": "not_found", "query": request.ticket}
        return {"outcome": "found", "total": 1, "tickets": [_ticket_view(state, row)]}
    if request.customer:
        customer = resolve_customer(request.customer, state)
        if customer.found is None:
            return _unknown_customer(request.customer, customer, state)
        rows = [r for r in rows if r["customer_id"] == customer.found]
    wanted = request.status or "open"
    if wanted == "open":
        rows = [r for r in rows if r["status"] in OPEN_TICKET]
    elif wanted == "open-only":
        rows = [r for r in rows if r["status"] == "open"]
    elif wanted != "all":
        rows = [r for r in rows if r["status"] == wanted]
    if not rows:
        return {"outcome": "none", "filter": wanted}
    return {
        "outcome": "found",
        "filter": wanted,
        "total": len(rows),
        "tickets": [_ticket_view(state, r) for r in rows[-MAX_LISTED:]],
        "note": "Statuses are as saved; status changes made on the Tickets page stay in that "
        "browser tab.",
    }


CATEGORY_WORDS: dict[str, TicketCategory] = {
    "delivery": "delivery",
    "product-quality": "product-quality",
    "quality": "product-quality",
    "product": "product-quality",
    "billing": "billing",
    "invoice": "billing",
    "payment": "billing",
    "returns": "returns",
    "return": "returns",
    "refund": "returns",
    "order-change": "order-change",
    "order": "order-change",
    "general": "general",
}


class TicketRequest(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid", str_strip_whitespace=True)

    customer: str = Field(min_length=1, max_length=120)
    subject: Text = Field(min_length=1)
    description: OptionalText = None
    category: TicketCategory = "general"
    priority: Priority = "medium"
    dispatch: OptionalText = None

    _blank = field_validator("description", "dispatch", mode="before")(blank_to_none)

    @field_validator("category", mode="before")
    @classmethod
    def _category_words(cls, value: object) -> object:
        if value is None or (isinstance(value, str) and not value.strip()):
            return "general"
        if isinstance(value, str):
            word = value.strip().lower().replace("_", "-").replace(" ", "-")
            return CATEGORY_WORDS.get(word, word)
        return value

    @field_validator("priority", mode="before")
    @classmethod
    def _priority_words(cls, value: object) -> object:
        if value is None or (isinstance(value, str) and not value.strip()):
            return "medium"
        if isinstance(value, str):
            word = value.strip().lower()
            return {"normal": "medium", "critical": "urgent", "highest": "urgent"}.get(word, word)
        return value


@dataclass(frozen=True)
class TicketPlan:
    kind: ClassVar[ActionKind] = "ticket"
    customer_id: str
    customer_name: str
    subject: str
    summary: str
    category: TicketCategory
    priority: Priority
    dispatch_id: str | None
    language: LiveLanguage

    def readback(self) -> str:
        details = f" Details: {self.summary}." if self.summary != self.subject else ""
        link = f" Linked to dispatch {self.dispatch_id}." if self.dispatch_id else ""
        return (
            f"Raise a {self.priority} priority {self.category.replace('-', ' ')} support ticket "
            f"for {self.customer_name} ({self.customer_id}). Subject: {self.subject}.{details}"
            f"{link}"
        )

    def details(self) -> dict[str, object]:
        return {
            "customer": f"{self.customer_name} ({self.customer_id})",
            "subject": self.subject,
            "summary": self.summary,
            "category": self.category,
            "priority": self.priority,
            "dispatch_id": self.dispatch_id,
        }

    def request(self) -> TicketCreateRequest:
        return TicketCreateRequest(
            customer_id=self.customer_id,
            subject=self.subject,
            summary=self.summary,
            category=self.category,
            priority=self.priority,
            channel="voice-assistant",
            language=self.language,
            dispatch_id=self.dispatch_id,
        )

    def commit(self, state: DemoStoreState, ctx: "CommitContext") -> "Committed":
        ticket, delivery = apply_ticket(
            state,
            self.request(),
            now=ctx.now,
            webhook_configured=ctx.webhook_configured,
            source="assistant",
            session_id=ctx.session_id,
        )
        return Committed(
            record_id=ticket.id,
            summary=(
                f"Ticket {ticket.id} raised for {self.customer_name}: "
                f"{ticket.subject} ({ticket.priority} priority)"
            ),
            effects=[
                f"Ticket {ticket.id} saved in the local store; it is listed on the Tickets page.",
            ],
            delivery=delivery,
        )


def plan_ticket(
    arguments: object, state: DemoStoreState, language: LiveLanguage
) -> TicketPlan | ProposalInvalidInput | ProposalRejected | dict[str, object]:
    try:
        request = TicketRequest.model_validate(arguments)
    except ValidationError as exc:
        return ProposalInvalidInput(errors=describe_errors(exc))
    customer = resolve_customer(request.customer, state)
    if customer.found is None:
        return _unknown_customer(request.customer, customer, state)
    dispatch_id: str | None = None
    if request.dispatch:
        dispatch = resolve_dispatch(state, request.dispatch)
        if dispatch is None:
            return ProposalRejected(reasons=[f"Dispatch {request.dispatch} was not found."])
        dispatch_id = dispatch.id
    subject = " ".join(request.subject.split())
    summary = " ".join((request.description or "").split()) or subject
    plan = TicketPlan(
        customer_id=customer.found,
        customer_name=customer_name(customer.found, state),
        subject=subject,
        summary=summary,
        category=request.category,
        priority=request.priority,
        dispatch_id=dispatch_id,
        language=language,
    )
    ticket_request = plan.request()
    problems = ticket_field_problems(ticket_request) + ticket_link_problems(state, ticket_request)
    if problems:
        return ProposalRejected(reasons=problems)
    return plan


# --- Escalations ---


def resolve_escalation(spoken: str) -> ReferenceEscalation | None:
    number = _number(spoken)
    return reference().escalations.get(f"ESC-{number:04d}") if number is not None else None


def escalation_about(escalation: ReferenceEscalation) -> str:
    if escalation.source_kind == "dispatch":
        dispatch = reference().dispatches.get(escalation.source_id)
        who = f" for {customer_name(dispatch.customer_id)}" if dispatch else ""
        return f"dispatch {escalation.source_id}{who}"
    if escalation.source_kind == "ticket":
        ticket = reference().tickets.get(escalation.source_id)
        if ticket is None:
            return f"ticket {escalation.source_id}"
        return f"ticket {ticket.id} ({ticket.subject}) for {customer_name(ticket.customer_id)}"
    return f"assistant session {escalation.source_id}"


def _decided_by_text(escalation: ReferenceEscalation) -> str:
    actor = member_name(OWNER_ID) or OWNER_ID
    role = ROLE_LABELS[member_role(OWNER_ID) or "owner"]
    if escalation.supervisor_id == OWNER_ID:
        return f"Decided by {actor} ({role})."
    supervisor = member_name(escalation.supervisor_id) or escalation.supervisor_id
    return f"Decided by {actor} ({role}) on behalf of {supervisor}."


def escalation_view(state: DemoStoreState, escalation: ReferenceEscalation) -> dict[str, object]:
    status = current_escalation_status(state, escalation.id) or escalation.status
    return {
        "id": escalation.id,
        "status": status,
        "priority": escalation.priority,
        "reason": escalation.reason,
        "about": escalation_about(escalation),
        "supervisor": member_name(escalation.supervisor_id) or escalation.supervisor_id,
        "raised_by": _member(escalation.raised_by) or "the assistant",
        "resolution_note": latest_escalation_note(state, escalation.id),
        "can_decide": [
            DECISION_VERBS[d].lower() for d in ESCALATION_TRANSITIONS[status] if d != "pending"
        ],
    }


EscalationFilter = Literal["open", "pending", "acknowledged", "resolved", "dismissed", "all"]


class FindEscalationsRequest(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid", str_strip_whitespace=True)

    escalation: OptionalText = None
    related_to: OptionalText = None
    status: EscalationFilter | None = None

    _blank = field_validator("escalation", "related_to", "status", mode="before")(blank_to_none)


def _related(state: DemoStoreState, escalation: ReferenceEscalation, spoken: str) -> bool:
    number = _number(spoken)
    if number is not None:
        return escalation.source_id in (f"DSP-{number}", f"TKT-{number}", f"SES-{number:04d}")
    customer = resolve_customer(spoken, state)
    return customer.found is not None and customer_name(customer.found, state) in escalation_about(
        escalation
    )


def find_escalations(arguments: object, state: DemoStoreState) -> dict[str, object]:
    try:
        request = FindEscalationsRequest.model_validate(arguments)
    except ValidationError as exc:
        return ProposalInvalidInput(errors=describe_errors(exc)).model_dump()
    if request.escalation:
        found = resolve_escalation(request.escalation)
        if found is None:
            return {
                "outcome": "not_found",
                "query": request.escalation,
                "known_escalations": list(reference().escalations),
            }
        return {"outcome": "found", "total": 1, "escalations": [escalation_view(state, found)]}
    escalations = list(reference().escalations.values())
    if request.related_to:
        escalations = [e for e in escalations if _related(state, e, request.related_to)]
    wanted = request.status or ("all" if request.related_to else "open")
    views = [escalation_view(state, e) for e in escalations]
    if wanted == "open":
        views = [v for v in views if v["status"] in OPEN_ESCALATION]
    elif wanted != "all":
        views = [v for v in views if v["status"] == wanted]
    if not views:
        return {"outcome": "none", "filter": wanted}
    return {"outcome": "found", "filter": wanted, "total": len(views), "escalations": views}


class EscalationDecisionToolRequest(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid", str_strip_whitespace=True)

    escalation: str = Field(min_length=1, max_length=60)
    decision: EscalationDecision
    note: OptionalText = None

    @field_validator("decision", mode="before")
    @classmethod
    def _decision_words(cls, value: object) -> object:
        if isinstance(value, str):
            return DECISION_WORDS.get(value.strip().lower(), value.strip().lower())
        return value


@dataclass(frozen=True)
class EscalationDecisionPlan:
    kind: ClassVar[ActionKind] = "escalation_decision"
    escalation_id: str
    previous_status: EscalationStatus
    decision: EscalationDecision
    note: str
    priority: Priority
    about: str
    decided_by: str

    def readback(self) -> str:
        note = f" Note: {self.note}." if self.note else ""
        return (
            f"{DECISION_VERBS[self.decision]} escalation {self.escalation_id} ({self.priority} "
            f"priority, about {self.about}). It is {self.previous_status} now.{note} "
            f"{self.decided_by}"
        )

    def details(self) -> dict[str, object]:
        return {
            "escalation_id": self.escalation_id,
            "previous_status": self.previous_status,
            "new_status": self.decision,
            "note": self.note or None,
            "about": self.about,
        }

    def commit(self, state: DemoStoreState, ctx: "CommitContext") -> "Committed":
        record = apply_escalation_decision(
            state,
            EscalationDecisionRequest(
                escalation_id=self.escalation_id,
                previous_status=self.previous_status,
                decision=self.decision,
                note=self.note,
                actor_id=OWNER_ID,
            ),
            now=ctx.now,
            source="assistant",
            session_id=ctx.session_id,
        )
        return Committed(
            record_id=record.id,
            summary=f"Escalation {self.escalation_id} is now {self.decision}",
            effects=[
                f"Escalation decision {record.id} saved in the local store. Nobody was notified.",
            ],
            delivery=None,
        )


def plan_escalation_decision(
    arguments: object, state: DemoStoreState
) -> EscalationDecisionPlan | ProposalInvalidInput | ProposalRejected | dict[str, object]:
    try:
        request = EscalationDecisionToolRequest.model_validate(arguments)
    except ValidationError as exc:
        return ProposalInvalidInput(errors=describe_errors(exc))
    escalation = resolve_escalation(request.escalation)
    if escalation is None:
        return {
            "outcome": "not_found",
            "query": request.escalation,
            "known_escalations": list(reference().escalations),
        }
    current = current_escalation_status(state, escalation.id)
    assert current is not None
    note = " ".join((request.note or "").split())
    try:
        problems = escalation_decision_problems(
            state,
            EscalationDecisionRequest(
                escalation_id=escalation.id,
                previous_status=current,
                decision=request.decision,
                note=note,
                actor_id=OWNER_ID,
            ),
        )
    except OperationRejected as exc:
        problems = exc.reasons
    if problems:
        return ProposalRejected(reasons=problems)
    authority = escalation_authority(escalation, OWNER_ID)
    assert not isinstance(authority, OperationRejected)
    return EscalationDecisionPlan(
        escalation_id=escalation.id,
        previous_status=current,
        decision=request.decision,
        note=note,
        priority=escalation.priority,
        about=escalation_about(escalation),
        decided_by=_decided_by_text(escalation),
    )


# --- Committing (called by the toolbox inside its store transaction) ---


@dataclass(frozen=True)
class CommitContext:
    now: datetime
    session_id: str
    webhook_configured: bool


@dataclass(frozen=True)
class Committed:
    record_id: str
    summary: str
    effects: list[str]
    delivery: WebhookDelivery | None


OperationPlan = DispatchUpdatePlan | TicketPlan | EscalationDecisionPlan


def commit_operation(state: DemoStoreState, plan: OperationPlan, ctx: CommitContext) -> Committed:
    """Saves a confirmed plan. A rule broken since the read-back becomes ``ActionNoLongerValid``."""
    try:
        return plan.commit(state, ctx)
    except OperationRejected as exc:
        raise ActionNoLongerValid(exc.reasons) from exc
