"""Dispatch status changes, tickets, escalation decisions and generic webhook deliveries saved in
the local demo store.

These mirror the frontend domain (``frontend/src/lib/domain/{dispatches,tickets,supervisor}.ts``).
Records are saved in the local JSON demo store only; ``execution`` says so. Webhook deliveries
record whether the optional generic outbound webhook accepted each event. They are not a CRM or
ERP connection.
"""

from typing import Annotated, Literal

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, StringConstraints

DispatchStatus = Literal["scheduled", "packed", "in-transit", "delivered", "cancelled"]
TicketStatus = Literal["open", "in-progress", "waiting-on-customer", "resolved", "closed"]
TicketCategory = Literal[
    "delivery", "product-quality", "billing", "returns", "order-change", "general"
]
TicketChannel = Literal["phone", "whatsapp", "email", "voice-assistant"]
Priority = Literal["low", "medium", "high", "urgent"]
LanguageCode = Literal["en-IN", "hi-IN", "mr-IN"]
RecordSource = Literal["web", "assistant"]
EscalationStatus = Literal["pending", "acknowledged", "resolved", "dismissed"]
EscalationDecision = Literal["acknowledged", "resolved", "dismissed"]
"""A decision, named by the status it leads to (frontend ``ESCALATION_DECISIONS``)."""

MAX_DISPATCH_NOTE_LENGTH = 200
"""Same as the frontend ``MAX_DISPATCH_NOTE_LENGTH``."""
MAX_DISPATCH_QUANTITY = 100_000
MAX_DISPATCH_ITEMS = 20
MAX_TICKET_SUBJECT_LENGTH = 120
MAX_TICKET_SUMMARY_LENGTH = 1000
MAX_ESCALATION_NOTE_LENGTH = 200
"""Same as the frontend ``MAX_ESCALATION_NOTE_LENGTH``."""

RawText = Annotated[str, StringConstraints(max_length=2000)]


# --- Requests ---


class DispatchItemInput(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    product_id: str = Field(min_length=1, max_length=40)
    quantity: int = Field(ge=1, le=MAX_DISPATCH_QUANTITY)


class DispatchDestination(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    city: str = Field(min_length=1, max_length=80)
    state: str = Field(min_length=1, max_length=80)


class DispatchCreateRequest(BaseModel):
    """Create a scheduled dispatch in the local demo store."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    customer_id: str = Field(min_length=1, max_length=40)
    order_ref: str | None = Field(default=None, max_length=40)
    destination_city: str | None = Field(default=None, max_length=80)
    destination_state: str | None = Field(default=None, max_length=80)
    items: list[DispatchItemInput] = Field(min_length=1, max_length=MAX_DISPATCH_ITEMS)
    assignee_id: str | None = Field(default=None, max_length=40)
    scheduled_for: AwareDatetime | None = None
    expected_by: AwareDatetime | None = None


CustomerType = Literal["contractor", "retailer", "builder", "institution"]
MAX_CUSTOMER_NAME_LENGTH = 120


class CustomerCreateRequest(BaseModel):
    """A customer added while creating a dispatch or a ticket."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    name: str = Field(min_length=1, max_length=MAX_CUSTOMER_NAME_LENGTH)
    contact_name: str | None = Field(default=None, max_length=80)
    type: CustomerType = "retailer"
    city: str = Field(min_length=1, max_length=80)
    state: str = Field(min_length=1, max_length=80)
    preferred_language: LanguageCode = "en-IN"


class DispatchChangeRequest(BaseModel):
    """A status change as confirmed on /dispatches. Re-checked against the saved state."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    dispatch_id: str = Field(min_length=1, max_length=40)
    previous_status: DispatchStatus = Field(
        description="The status the person saw; refused if the dispatch has moved on since."
    )
    new_status: DispatchStatus
    reason: RawText = ""


class TicketCreateRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    customer_id: str = Field(min_length=1, max_length=40)
    subject: RawText
    summary: RawText
    category: TicketCategory
    priority: Priority
    channel: TicketChannel = "phone"
    language: LanguageCode = "en-IN"
    assignee_id: str | None = Field(default=None, max_length=40)
    dispatch_id: str | None = Field(default=None, max_length=40)


class EscalationDecisionRequest(BaseModel):
    """A supervisor decision on an escalation. Re-checked against the saved decisions."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    escalation_id: str = Field(min_length=1, max_length=40)
    previous_status: EscalationStatus = Field(
        description="The status the person saw; refused if the escalation has moved on since."
    )
    decision: EscalationDecision
    note: RawText = ""
    actor_id: str = Field(default="TM-01", min_length=1, max_length=40)


# --- Webhook delivery ---

WebhookEventType = Literal[
    "dispatch.created", "dispatch.status_changed", "ticket.created", "webhook.test"
]
WebhookDeliveryStatus = Literal["not_configured", "pending", "delivered", "failed"]


class WebhookDeliveryView(BaseModel):
    """What the UI shows about one event's delivery. Never contains the URL or the secret."""

    id: str
    event_id: str
    event_type: WebhookEventType
    record_id: str | None
    status: WebhookDeliveryStatus
    attempts: int
    http_status: int | None
    detail: str
    created_at: AwareDatetime
    last_attempt_at: AwareDatetime | None


class WebhookDelivery(WebhookDeliveryView):
    """Stored delivery, including the exact event body so a retry resends the same event."""

    model_config = ConfigDict(extra="forbid")

    id: str = Field(pattern=r"^WHD-\d{4,}$")
    payload: dict[str, object]

    def view(self) -> WebhookDeliveryView:
        return WebhookDeliveryView.model_validate(self.model_dump(exclude={"payload"}))


# --- Records ---


class DispatchRecord(BaseModel):
    """A dispatch created in the demo. Shaped like the frontend ``Dispatch`` (snake_case)."""

    model_config = ConfigDict(extra="forbid")

    id: str = Field(pattern=r"^DSP-\d{4,}$")
    order_ref: str = Field(pattern=r"^SO-[A-Za-z0-9-]+$")
    customer_id: str
    destination: DispatchDestination
    items: list[DispatchItemInput] = Field(min_length=1)
    status: DispatchStatus = "scheduled"
    assignee_id: str | None
    created_at: AwareDatetime = Field()
    scheduled_for: AwareDatetime
    expected_by: AwareDatetime
    dispatched_at: AwareDatetime | None = None
    delivered_at: AwareDatetime | None = None
    updated_at: AwareDatetime = Field()
    recorded_at: AwareDatetime = Field()
    source: RecordSource = "web"
    execution: Literal["local-demo"] = "local-demo"


class DispatchChangeRecord(BaseModel):
    """One saved dispatch status change. Applied on top of the sample dispatch by every page."""

    model_config = ConfigDict(extra="forbid")

    id: str = Field(pattern=r"^DSC-\d{4,}$")
    sequence: int = Field(ge=1)
    dispatch_id: str
    order_ref: str
    previous_status: DispatchStatus
    new_status: DispatchStatus
    reason: str | None
    effective_at: AwareDatetime = Field()
    recorded_at: AwareDatetime = Field()
    source: RecordSource = "web"
    execution: Literal["local-demo"] = "local-demo"


class TicketRecord(BaseModel):
    """A ticket created in the demo. Shaped like the frontend ``Ticket`` (snake_case)."""

    model_config = ConfigDict(extra="forbid")

    id: str = Field(pattern=r"^TKT-\d{4,}$")
    customer_id: str
    subject: str
    summary: str
    category: TicketCategory
    priority: Priority
    status: TicketStatus = "open"
    channel: TicketChannel
    language: LanguageCode
    assignee_id: str | None
    dispatch_id: str | None
    created_at: AwareDatetime = Field()
    recorded_at: AwareDatetime = Field()
    source: RecordSource = "web"
    execution: Literal["local-demo"] = "local-demo"


class CustomerRecord(BaseModel):
    """A customer saved in the local store. Shaped like the frontend ``Customer`` (snake_case)."""

    model_config = ConfigDict(extra="forbid")

    id: str = Field(pattern=r"^CUS-\d{4,}$")
    name: str
    contact_name: str | None
    type: CustomerType
    city: str
    state: str
    preferred_language: LanguageCode
    created_at: AwareDatetime
    source: RecordSource = "web"


class EscalationDecisionRecord(BaseModel):
    """One saved escalation decision. Applied on top of the sample escalation by every page.

    Shaped like the frontend ``EscalationDecisionEntry`` (snake_case), plus where it came from.
    """

    model_config = ConfigDict(extra="forbid")

    id: str = Field(pattern=r"^ESD-\d{4,}$")
    sequence: int = Field(ge=1)
    escalation_id: str
    previous_status: EscalationStatus
    new_status: EscalationStatus
    decided_by: str
    on_behalf_of: str | None
    note: str | None
    effective_at: AwareDatetime = Field()
    recorded_at: AwareDatetime = Field()
    source: RecordSource = "web"
    session_id: str | None = None
    execution: Literal["local-demo"] = "local-demo"


# --- Responses ---


class SavedDispatch(BaseModel):
    dispatch: DispatchRecord
    webhook: WebhookDeliveryView | None


class SavedDispatchChange(BaseModel):
    change: DispatchChangeRecord
    webhook: WebhookDeliveryView | None


class SavedTicket(BaseModel):
    ticket: TicketRecord
    webhook: WebhookDeliveryView | None


class SavedEscalationDecision(BaseModel):
    decision: EscalationDecisionRecord
