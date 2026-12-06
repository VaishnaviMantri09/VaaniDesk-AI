"""The fictional sample dataset as reference records: the same records the frontend shows.

The frontend pages (dispatches, tickets, inventory, customers) are still built from the sample data
in ``frontend/src/lib/mock``. Its customers, products and team members are offered in the create
dialogs, so the backend must know them too, or every create is rejected ("Choose a saved
customer", "Product PRD-002 is not in the inventory", ...). The app installs this set at start-up
(``SAMPLE_DATA_ENABLED``, on by default) and the tests install it as their fixture set.

The records are the backend copy of the frontend sample data in
``app/services/{inventory,knowledge,operations}_data.py`` (kept in step by the parity tests), with
the sample's fixed "now", so "today", "delayed" and saved changes match what the frontend shows.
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


SAMPLE_REFERENCE_DATA = ReferenceData(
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
