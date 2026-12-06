"""The fixed record set and clock every test runs against (installed by ``conftest.py``).

The app itself ships with no business records (``app/services/reference_data.py``). Tests install
this fictional dataset instead: the copy of the frontend sample data in
``app/services/{inventory,knowledge,operations}_data.py`` (kept in step with the frontend by the
parity tests), with its fixed "now", so expectations stay deterministic.
"""

from dataclasses import fields
from typing import Any

from app.services.inventory_data import SAMPLE_PRODUCTS
from app.services.knowledge_data import SAMPLE_ARTICLES
from app.services.operations_data import (
    SAMPLE_CUSTOMER_CONTACTS,
    SAMPLE_CUSTOMER_LOCATIONS,
    SAMPLE_CUSTOMERS,
    SAMPLE_DISPATCHES,
    SAMPLE_ESCALATIONS,
    SAMPLE_MEMBER_NAMES,
    SAMPLE_MEMBER_ROLES,
    SAMPLE_NOW,
    SAMPLE_TICKETS,
)
from app.services.reference_data import (
    CustomerInfo,
    ReferenceData,
    ReferenceDispatch,
    ReferenceEscalation,
    ReferenceTicket,
)


def _field_values(record: Any) -> dict[str, Any]:
    return {f.name: getattr(record, f.name) for f in fields(record)}


def _customer(customer_id: str, name: str) -> CustomerInfo:
    city, state = SAMPLE_CUSTOMER_LOCATIONS[customer_id]
    return CustomerInfo(
        name=name, contact_name=SAMPLE_CUSTOMER_CONTACTS[customer_id], city=city, state=state
    )


FIXTURE_DATA = ReferenceData(
    products=tuple(SAMPLE_PRODUCTS),
    articles=tuple(SAMPLE_ARTICLES),
    customers={cid: _customer(cid, name) for cid, name in SAMPLE_CUSTOMERS.items()},
    dispatches={k: ReferenceDispatch(**_field_values(v)) for k, v in SAMPLE_DISPATCHES.items()},
    tickets={k: ReferenceTicket(**_field_values(v)) for k, v in SAMPLE_TICKETS.items()},
    escalations={k: ReferenceEscalation(**_field_values(v)) for k, v in SAMPLE_ESCALATIONS.items()},
    member_names=SAMPLE_MEMBER_NAMES,
    member_roles=SAMPLE_MEMBER_ROLES,
    fixed_now=SAMPLE_NOW,
)
