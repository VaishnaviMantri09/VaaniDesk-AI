"""The parts of the frontend sample data the backend needs to check dispatch and ticket writes.

Copied from ``frontend/src/lib/mock/{clock,dispatches,customers,workspace,tickets,escalations}.ts``
(fictional data). The parity tests in ``tests/test_operations.py`` and
``tests/test_voice_operations.py`` read those files and fail if this copy drifts.
"""

from dataclasses import dataclass
from datetime import datetime

from app.schemas.operations import (
    DispatchStatus,
    EscalationStatus,
    Priority,
    TicketCategory,
    TicketStatus,
)

SAMPLE_NOW = datetime.fromisoformat("2026-12-01T11:30:00+05:30")
"""The sample dataset's fixed 'now' (frontend ``SAMPLE_NOW``). Saved changes take effect at it."""


@dataclass(frozen=True)
class SampleDispatch:
    id: str
    order_ref: str
    customer_id: str
    status: DispatchStatus
    assignee_id: str | None
    updated_at: datetime
    city: str
    expected_by: datetime
    """Promised delivery time: a still-active dispatch past it is delayed."""


def _d(
    id: str,
    order_ref: str,
    customer_id: str,
    status: DispatchStatus,
    assignee_id: str | None,
    updated_at: str,
    city: str,
    expected_by: str,
) -> SampleDispatch:
    return SampleDispatch(
        id,
        order_ref,
        customer_id,
        status,
        assignee_id,
        datetime.fromisoformat(updated_at),
        city,
        datetime.fromisoformat(expected_by),
    )


SAMPLE_DISPATCHES: dict[str, SampleDispatch] = {
    d.id: d
    for d in (
        _d(
            "DSP-1036",
            "SO-0412",
            "CUS-003",
            "delivered",
            "TM-04",
            "2026-11-27T13:05:00+05:30",
            "Pimpri-Chinchwad",
            "2026-11-27T14:00:00+05:30",
        ),
        _d(
            "DSP-1037",
            "SO-0415",
            "CUS-006",
            "delivered",
            "TM-05",
            "2026-11-28T16:10:00+05:30",
            "Mumbai",
            "2026-11-28T17:00:00+05:30",
        ),
        _d(
            "DSP-1038",
            "SO-0417",
            "CUS-007",
            "cancelled",
            None,
            "2026-11-28T12:20:00+05:30",
            "Satara",
            "2026-11-29T15:00:00+05:30",
        ),
        _d(
            "DSP-1039",
            "SO-0418",
            "CUS-002",
            "delivered",
            "TM-04",
            "2026-11-29T12:45:00+05:30",
            "Pune",
            "2026-11-29T13:00:00+05:30",
        ),
        _d(
            "DSP-1040",
            "SO-0416",
            "CUS-010",
            "delivered",
            "TM-05",
            "2026-11-30T11:20:00+05:30",
            "Nagpur",
            "2026-11-30T12:00:00+05:30",
        ),
        _d(
            "DSP-1041",
            "SO-0421",
            "CUS-001",
            "delivered",
            "TM-04",
            "2026-12-01T10:20:00+05:30",
            "Pune",
            "2026-12-01T11:00:00+05:30",
        ),
        _d(
            "DSP-1042",
            "SO-0422",
            "CUS-005",
            "delivered",
            "TM-08",
            "2026-12-01T11:05:00+05:30",
            "Pune",
            "2026-12-01T12:00:00+05:30",
        ),
        _d(
            "DSP-1043",
            "SO-0419",
            "CUS-002",
            "scheduled",
            "TM-04",
            "2026-11-30T09:10:00+05:30",
            "Pune",
            "2026-11-30T18:00:00+05:30",
        ),
        _d(
            "DSP-1044",
            "SO-0424",
            "CUS-004",
            "scheduled",
            "TM-05",
            "2026-11-30T17:45:00+05:30",
            "Nashik",
            "2026-12-02T17:00:00+05:30",
        ),
        _d(
            "DSP-1045",
            "SO-0423",
            "CUS-008",
            "packed",
            "TM-04",
            "2026-12-01T10:40:00+05:30",
            "Pune",
            "2026-12-01T18:00:00+05:30",
        ),
        _d(
            "DSP-1046",
            "SO-0425",
            "CUS-009",
            "packed",
            "TM-08",
            "2026-12-01T09:55:00+05:30",
            "Kolhapur",
            "2026-12-02T13:00:00+05:30",
        ),
        _d(
            "DSP-1047",
            "SO-0420",
            "CUS-003",
            "in-transit",
            "TM-08",
            "2026-12-01T10:15:00+05:30",
            "Pimpri-Chinchwad",
            "2026-12-01T10:00:00+05:30",
        ),
        _d(
            "DSP-1048",
            "SO-0426",
            "CUS-006",
            "in-transit",
            "TM-05",
            "2026-12-01T06:20:00+05:30",
            "Mumbai",
            "2026-12-01T16:00:00+05:30",
        ),
        _d(
            "DSP-1049",
            "SO-0427",
            "CUS-001",
            "in-transit",
            "TM-04",
            "2026-12-01T09:45:00+05:30",
            "Pune",
            "2026-12-01T13:00:00+05:30",
        ),
    )
}

SAMPLE_CUSTOMERS: dict[str, str] = {
    "CUS-001": "Shree Ganesh Electricals",
    "CUS-002": "Bhosale Electrical Works",
    "CUS-003": "Sai Hardware Mart",
    "CUS-004": "Godavari Power Solutions",
    "CUS-005": "Nilgiri Constructions",
    "CUS-006": "Mehta Lighting House",
    "CUS-007": "Krishna Agro Engineering",
    "CUS-008": "Shivneri Homes",
    "CUS-009": "Vidya Niketan School",
    "CUS-010": "Nagpur Electric Point",
}

SAMPLE_CUSTOMER_LOCATIONS: dict[str, tuple[str, str]] = {
    "CUS-001": ("Pune", "Maharashtra"),
    "CUS-002": ("Pune", "Maharashtra"),
    "CUS-003": ("Pimpri-Chinchwad", "Maharashtra"),
    "CUS-004": ("Nashik", "Maharashtra"),
    "CUS-005": ("Pune", "Maharashtra"),
    "CUS-006": ("Mumbai", "Maharashtra"),
    "CUS-007": ("Satara", "Maharashtra"),
    "CUS-008": ("Pune", "Maharashtra"),
    "CUS-009": ("Kolhapur", "Maharashtra"),
    "CUS-010": ("Nagpur", "Maharashtra"),
}

SAMPLE_MEMBER_ROLES: dict[str, str] = {
    "TM-01": "owner",
    "TM-02": "operations-manager",
    "TM-03": "warehouse",
    "TM-04": "delivery",
    "TM-05": "delivery",
    "TM-06": "support",
    "TM-07": "support",
    "TM-08": "delivery",
}

SAMPLE_MEMBER_NAMES: dict[str, str] = {
    "TM-01": "Priya Sharma",
    "TM-02": "Rahul Deshmukh",
    "TM-03": "Sunil Jadhav",
    "TM-04": "Ganesh Pawar",
    "TM-05": "Imran Shaikh",
    "TM-06": "Sneha Kulkarni",
    "TM-07": "Anjali Verma",
    "TM-08": "Amit Gaikwad",
}

CURRENT_MEMBER_ID = "TM-01"
"""The signed-in sample member (frontend ``CURRENT_MEMBER_ID``): the owner. Decisions made through
the assistant are made in their name."""

SAMPLE_CUSTOMER_CONTACTS: dict[str, str] = {
    "CUS-001": "Mahesh Patil",
    "CUS-002": "Sachin Bhosale",
    "CUS-003": "Ramesh Gupta",
    "CUS-004": "Kiran Wagh",
    "CUS-005": "Nitin More",
    "CUS-006": "Hitesh Mehta",
    "CUS-007": "Prakash Shinde",
    "CUS-008": "Farhan Qureshi",
    "CUS-009": "Suresh Chavan",
    "CUS-010": "Anil Thakre",
}


@dataclass(frozen=True)
class SampleTicket:
    id: str
    customer_id: str
    subject: str
    category: TicketCategory
    priority: Priority
    status: TicketStatus


SAMPLE_TICKETS: dict[str, SampleTicket] = {
    t.id: t
    for t in (
        SampleTicket(
            "TKT-2041", "CUS-002", "Copper wire order not delivered", "delivery", "urgent", "open"
        ),
        SampleTicket(
            "TKT-2042", "CUS-003", "Delivery running late", "delivery", "high", "in-progress"
        ),
        SampleTicket(
            "TKT-2043", "CUS-006", "LED panel lights flickering", "product-quality", "high", "open"
        ),
        SampleTicket(
            "TKT-2044",
            "CUS-001",
            "Invoice shows wrong quantity",
            "billing",
            "medium",
            "in-progress",
        ),
        SampleTicket(
            "TKT-2045",
            "CUS-005",
            "Add 50 junction boxes to next order",
            "order-change",
            "low",
            "open",
        ),
        SampleTicket(
            "TKT-2046",
            "CUS-009",
            "Installation guide for panel lights",
            "general",
            "low",
            "waiting-on-customer",
        ),
        SampleTicket(
            "TKT-2047", "CUS-004", "Return of 5 damaged MCBs", "returns", "medium", "in-progress"
        ),
        SampleTicket(
            "TKT-2048",
            "CUS-010",
            "Fan regulator noise after installation",
            "product-quality",
            "medium",
            "open",
        ),
        SampleTicket(
            "TKT-2049", "CUS-007", "Cancel pedestal fan order", "order-change", "low", "resolved"
        ),
        SampleTicket("TKT-2050", "CUS-006", "Invoice copy requested", "billing", "low", "closed"),
        SampleTicket(
            "TKT-2051",
            "CUS-003",
            "Wrong colour LED bulbs received",
            "returns",
            "medium",
            "resolved",
        ),
        SampleTicket(
            "TKT-2052", "CUS-008", "Bulk price for ceiling fans", "general", "medium", "resolved"
        ),
    )
}


@dataclass(frozen=True)
class SampleEscalation:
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


def _e(
    id: str,
    source: tuple[str, str],
    raised_by: str | None,
    reason: str,
    priority: Priority,
    supervisor_id: str,
    status: EscalationStatus,
    times: tuple[str, str, str | None],
    resolution_note: str | None,
) -> SampleEscalation:
    created, updated, closed = times
    return SampleEscalation(
        id,
        source[0],
        source[1],
        raised_by,
        reason,
        priority,
        supervisor_id,
        status,
        datetime.fromisoformat(created),
        datetime.fromisoformat(updated),
        datetime.fromisoformat(closed) if closed else None,
        resolution_note,
    )


SAMPLE_ESCALATIONS: dict[str, SampleEscalation] = {
    e.id: e
    for e in (
        _e(
            "ESC-0029",
            ("ticket", "TKT-2051"),
            "TM-07",
            "Free replacement for wrong-colour bulbs needs approval.",
            "medium",
            "TM-02",
            "resolved",
            ("2026-11-28T10:00:00+05:30", "2026-11-28T17:30:00+05:30", "2026-11-28T17:30:00+05:30"),
            "Approved a free replacement, sent with the customer's next delivery.",
        ),
        _e(
            "ESC-0030",
            ("assistant-session", "SES-0102"),
            None,
            "The caller left before clarifying which order they meant.",
            "low",
            "TM-02",
            "dismissed",
            ("2026-11-30T10:07:00+05:30", "2026-11-30T11:00:00+05:30", "2026-11-30T11:00:00+05:30"),
            "No action needed; the team member followed up with the customer directly.",
        ),
        _e(
            "ESC-0031",
            ("dispatch", "DSP-1043"),
            None,
            "Order delayed: 1.5 sq mm copper wire is out of stock and the contractor's site work "
            "is waiting.",
            "urgent",
            "TM-02",
            "pending",
            ("2026-12-01T09:16:00+05:30", "2026-12-01T09:16:00+05:30", None),
            None,
        ),
        _e(
            "ESC-0032",
            ("ticket", "TKT-2041"),
            "TM-06",
            "Urgent complaint from a contractor about a missed delivery.",
            "high",
            "TM-02",
            "acknowledged",
            ("2026-12-01T09:42:00+05:30", "2026-12-01T10:05:00+05:30", None),
            None,
        ),
        _e(
            "ESC-0033",
            ("ticket", "TKT-2047"),
            "TM-02",
            "Return requested outside the 7-day window needs the owner's approval.",
            "medium",
            "TM-01",
            "pending",
            ("2026-12-01T09:25:00+05:30", "2026-12-01T09:25:00+05:30", None),
            None,
        ),
    )
}

FIRST_CREATED_DISPATCH_NUMBER = 5001
"""Created dispatches are numbered DSP-5001 upwards, clear of the sample dispatches (DSP-1036…)."""

FIRST_CREATED_TICKET_NUMBER = 5001
"""Created tickets are numbered TKT-5001 upwards, clear of the sample tickets (TKT-2041…)."""


def can_deliver(member_id: str | None) -> bool:
    return member_id is not None and SAMPLE_MEMBER_ROLES.get(member_id) == "delivery"


def can_handle_tickets(member_id: str) -> bool:
    return SAMPLE_MEMBER_ROLES.get(member_id) in ("support", "owner", "operations-manager")


def can_supervise(member_id: str) -> bool:
    return SAMPLE_MEMBER_ROLES.get(member_id) in ("owner", "operations-manager")
