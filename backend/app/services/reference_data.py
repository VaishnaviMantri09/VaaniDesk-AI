"""Records the backend knows besides the ones saved in the local store, and the clock it uses.

By default (``SAMPLE_DATA_ENABLED``) the app installs the fictional sample dataset at start-up
(``services/sample_reference.py``): the same customers, products, team members, dispatches,
tickets and escalations the frontend shows, with the sample's fixed clock. Records people create
are saved in the local store (``services/demo_store.py``) on top of it.

With the sample data turned off the app has no business records, only the signed-in member, the
workspace owner (``OWNER_ID``): there is no authentication yet, so decisions are made in the
owner's name.

Tests install the same sample set with ``installed`` (``tests/fixture_data.py``), so their
expectations stay deterministic.
"""

from collections.abc import Iterator, Mapping
from contextlib import contextmanager
from dataclasses import dataclass, field
from datetime import datetime

from app.schemas.actions import DemoStoreState
from app.schemas.inventory import Product
from app.schemas.knowledge import KnowledgeArticle
from app.schemas.operations import (
    DispatchStatus,
    EscalationStatus,
    Priority,
    TicketCategory,
    TicketStatus,
)
from app.services.demo_store import ist_now

OWNER_ID = "TM-01"
"""The signed-in member (frontend ``CURRENT_MEMBER_ID``): the workspace owner."""


@dataclass(frozen=True)
class ReferenceDispatch:
    id: str
    order_ref: str
    customer_id: str
    status: DispatchStatus
    assignee_id: str | None
    updated_at: datetime
    city: str
    expected_by: datetime
    """Promised delivery time: a still-active dispatch past it is delayed."""


@dataclass(frozen=True)
class ReferenceTicket:
    id: str
    customer_id: str
    subject: str
    category: TicketCategory
    priority: Priority
    status: TicketStatus


@dataclass(frozen=True)
class ReferenceEscalation:
    id: str
    source_kind: str
    """ticket, dispatch or assistant-session."""
    source_id: str
    raised_by: str | None
    """The member who raised it, or None when the assistant did."""
    reason: str
    priority: Priority
    supervisor_id: str
    status: EscalationStatus
    created_at: datetime
    updated_at: datetime
    closed_at: datetime | None
    resolution_note: str | None


@dataclass(frozen=True)
class CustomerInfo:
    name: str
    contact_name: str
    city: str
    state: str


@dataclass(frozen=True)
class ReferenceData:
    products: tuple[Product, ...] = ()
    articles: tuple[KnowledgeArticle, ...] = ()
    customers: Mapping[str, CustomerInfo] = field(default_factory=dict)
    dispatches: Mapping[str, ReferenceDispatch] = field(default_factory=dict)
    tickets: Mapping[str, ReferenceTicket] = field(default_factory=dict)
    escalations: Mapping[str, ReferenceEscalation] = field(default_factory=dict)
    member_names: Mapping[str, str] = field(default_factory=lambda: {OWNER_ID: "Owner"})
    member_roles: Mapping[str, str] = field(default_factory=lambda: {OWNER_ID: "owner"})
    fixed_now: datetime | None = None
    """A fixed 'now' for every rule and saved change (fixtures only); None uses the real clock."""


_current = ReferenceData()


def reference() -> ReferenceData:
    """The installed reference records: the sample set, or none (only the owner) when it is off."""
    return _current


def install(data: ReferenceData) -> None:
    """Installs ``data`` for the rest of the process (app start-up)."""
    global _current
    _current = data


@contextmanager
def installed(data: ReferenceData) -> Iterator[ReferenceData]:
    """Installs ``data`` until the block ends (tests)."""
    global _current
    previous, _current = _current, data
    try:
        yield data
    finally:
        _current = previous


def current_time() -> datetime:
    """Now (India time), or the fixed time of an installed fixture set."""
    return _current.fixed_now or ist_now()


def effective_time(recorded_at: datetime) -> datetime:
    """When a change saved at ``recorded_at`` takes effect: then, or at the fixed fixture time."""
    return _current.fixed_now or recorded_at


# --- Customers ---


def customer_directory(state: DemoStoreState | None) -> dict[str, CustomerInfo]:
    """Every known customer: reference customers, then the ones saved in the store."""
    customers = dict(_current.customers)
    if state is not None:
        for c in state.customers:
            customers[c.id] = CustomerInfo(c.name, c.contact_name or "", c.city, c.state)
    return customers


# --- Team members ---


def member_name(member_id: str | None) -> str | None:
    return _current.member_names.get(member_id) if member_id else None


def member_role(member_id: str | None) -> str | None:
    return _current.member_roles.get(member_id) if member_id else None


def can_deliver(member_id: str | None) -> bool:
    """Delivery staff, or the owner (who runs deliveries when there is no delivery team)."""
    return member_role(member_id) in ("delivery", "owner")


def can_handle_tickets(member_id: str) -> bool:
    return member_role(member_id) in ("support", "owner", "operations-manager")


def can_supervise(member_id: str) -> bool:
    return member_role(member_id) in ("owner", "operations-manager")
