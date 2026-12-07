"""Write actions the assistant can propose (field updates, workflows) and what the demo store keeps.

Every write goes through two steps: a *proposal* that validates and reads back the action without
changing anything, then an explicit confirmation that records it in the local demo store
(``app/services/demo_store.py``). Nothing here reaches a real inventory, purchasing or messaging
system: records say so in their ``execution`` field.
"""

from typing import Annotated, Literal

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, field_validator

from app.schemas.inventory import ProductCandidate, ProductRecord, StockStatus, StockUnit
from app.schemas.knowledge import UploadedDocument
from app.schemas.operations import (
    CustomerRecord,
    DispatchChangeRecord,
    DispatchRecord,
    EscalationDecisionRecord,
    TicketRecord,
    WebhookDelivery,
)

AdjustmentType = Literal["received", "issued", "correction"]
WorkflowName = Literal["reorder_request", "report_out_of_stock"]
ActionKind = Literal[
    "stock_update", "workflow", "handoff", "dispatch_update", "ticket", "escalation_decision"
]
ConfirmedVia = Literal["voice", "button"]
Execution = Literal["local-demo", "simulated", "webhook"]
"""Where an executed action went. ``webhook``: a configured external URL accepted it (handoffs)."""

MAX_ADJUSTMENT_QUANTITY = 100_000
"""Largest quantity one update or request may carry (same as the frontend)."""

MAX_REASON_LENGTH = 200
"""Longest reason or note after whitespace is normalised (same as the frontend)."""

MAX_RAW_TEXT_LENGTH = 500
"""Longest raw reason or note accepted before normalising, so oversized input fails early."""

ProductQuery = Annotated[
    str,
    Field(
        min_length=1,
        max_length=100,
        description="The product as the user named it: a name, a SKU or a product ID.",
    ),
]


def _require_alnum(value: str) -> str:
    if not any(char.isalnum() for char in value):
        raise ValueError("must contain at least one letter or digit")
    return value


# --- Tool arguments ---


class StockUpdateRequest(BaseModel):
    """Arguments of ``propose_stock_update``: a spoken field update about stock."""

    model_config = ConfigDict(frozen=True, extra="forbid", str_strip_whitespace=True)

    product: ProductQuery
    adjustment: AdjustmentType = Field(
        description=(
            "received: stock came in (adds). issued: stock went out (subtracts). "
            "correction: a physical count; the counted quantity replaces current stock."
        )
    )
    quantity: int = Field(ge=0, le=MAX_ADJUSTMENT_QUANTITY)
    reason: str = Field(
        max_length=MAX_RAW_TEXT_LENGTH,
        description="Why, in the user's words, e.g. 'supplier delivery' or 'monthly count'.",
    )

    _product_has_text = field_validator("product")(_require_alnum)


class WorkflowRequest(BaseModel):
    """Arguments of ``propose_workflow``. ``workflow`` is checked against the registry."""

    model_config = ConfigDict(frozen=True, extra="forbid", str_strip_whitespace=True)

    workflow: str = Field(min_length=1, max_length=60)
    product: ProductQuery
    quantity: int | None = Field(default=None, ge=1, le=MAX_ADJUSTMENT_QUANTITY)
    note: str | None = Field(default=None, max_length=MAX_RAW_TEXT_LENGTH)

    _product_has_text = field_validator("product")(_require_alnum)


HandoffUrgency = Literal["normal", "urgent"]


class HandoffRequest(BaseModel):
    """Arguments of ``propose_handoff``: pass the conversation to a person."""

    model_config = ConfigDict(frozen=True, extra="forbid", str_strip_whitespace=True)

    reason: str = Field(
        min_length=1,
        max_length=MAX_RAW_TEXT_LENGTH,
        description="Why a person is needed, e.g. 'customer wants a refund outside policy'.",
    )
    intent: str | None = Field(
        default=None,
        max_length=MAX_RAW_TEXT_LENGTH,
        description="What the user is trying to get done, in one sentence.",
    )
    urgency: HandoffUrgency = "normal"

    _reason_has_text = field_validator("reason")(_require_alnum)


# --- Proposal results (nothing has been written) ---


class ProposalNeedsConfirmation(BaseModel):
    outcome: Literal["needs_confirmation"] = "needs_confirmation"
    action_id: str
    kind: ActionKind
    readback: str = Field(description="Read this to the user, then ask them to confirm.")
    details: dict[str, object]
    expires_at: AwareDatetime
    replaces_action_id: str | None = Field(
        default=None, description="An earlier unconfirmed action this one replaced."
    )


class ProposalAmbiguous(BaseModel):
    outcome: Literal["ambiguous"] = "ambiguous"
    query: str
    total_matches: int
    matches: list[ProductCandidate]


class ProposalNotFound(BaseModel):
    outcome: Literal["not_found"] = "not_found"
    query: str


class ProposalRejected(BaseModel):
    """The request is understood but breaks a rule; explain the reasons to the user."""

    outcome: Literal["rejected"] = "rejected"
    reasons: list[str] = Field(min_length=1)


class ProposalInvalidInput(BaseModel):
    outcome: Literal["invalid_input"] = "invalid_input"
    errors: list[str] = Field(min_length=1)


class ProposalUnsupported(BaseModel):
    outcome: Literal["unsupported_workflow"] = "unsupported_workflow"
    requested: str
    supported: list[str]


class ActionIdRequest(BaseModel):
    """Arguments of ``confirm_pending_action`` and ``cancel_pending_action``."""

    model_config = ConfigDict(frozen=True, extra="forbid", str_strip_whitespace=True)

    action_id: str = Field(
        min_length=1, max_length=40, description="The action_id from the proposal result."
    )


# --- Confirmation results ---


class ActionExecuted(BaseModel):
    """Confirmed and recorded. Only now may the assistant say the action is done."""

    outcome: Literal["executed"] = "executed"
    action_id: str
    kind: ActionKind
    record_id: str
    execution: Execution
    summary: str
    effects: list[str]
    confirmed_via: ConfirmedVia


class ActionNotConfirmed(BaseModel):
    """No clear yes yet. The action is still pending: ask again, nothing was written."""

    outcome: Literal["not_confirmed"] = "not_confirmed"
    action_id: str
    reason: Literal["no_reply_heard", "unclear_reply"]
    readback: str
    expires_at: AwareDatetime


class ActionCancelled(BaseModel):
    outcome: Literal["cancelled"] = "cancelled"
    action_id: str
    reason: Literal["user_declined", "cancelled", "superseded", "session_ended"]


class ActionExpired(BaseModel):
    outcome: Literal["expired"] = "expired"
    action_id: str


class ActionFailed(BaseModel):
    """Confirmed, but re-checking at commit time failed. Nothing was written."""

    outcome: Literal["failed"] = "failed"
    action_id: str
    reasons: list[str] = Field(min_length=1)


class NoPendingAction(BaseModel):
    outcome: Literal["no_pending_action"] = "no_pending_action"
    requested_action_id: str | None
    pending_action_id: str | None = Field(
        description="The action actually awaiting confirmation, if any."
    )


ActionResolution = ActionExecuted | ActionCancelled | ActionExpired | ActionFailed
"""How a pending action ended."""


# --- Records kept by the local demo store ---


class StockAdjustmentRecord(BaseModel):
    """A confirmed field update, applied on top of the sample stock by later lookups."""

    model_config = ConfigDict(extra="forbid")

    id: str = Field(pattern=r"^ADJ-\d{4,}$")
    product_id: str
    sku: str
    product_name: str
    unit: StockUnit
    adjustment: AdjustmentType
    quantity: int
    reason: str
    previous_qty: int
    resulting_qty: int
    status_before: StockStatus
    status_after: StockStatus
    recorded_at: AwareDatetime
    session_id: str
    confirmed_via: ConfirmedVia
    confirmation_text: str | None
    execution: Literal["local-demo"] = "local-demo"


class WorkflowRunRecord(BaseModel):
    """A confirmed workflow run. Simulated: it is only written to the local demo store."""

    model_config = ConfigDict(extra="forbid")

    id: str = Field(pattern=r"^WF-\d{4,}$")
    workflow: WorkflowName
    product_id: str
    sku: str
    product_name: str
    quantity: int | None
    note: str | None
    summary: str
    effects: list[str]
    recorded_at: AwareDatetime
    session_id: str
    confirmed_via: ConfirmedVia
    confirmation_text: str | None
    execution: Literal["simulated"] = "simulated"


class ToolCallNote(BaseModel):
    model_config = ConfigDict(extra="forbid")

    turn: int = Field(ge=0)
    name: str
    outcome: str
    summary: str | None = Field(
        default=None,
        description="What a read-only lookup returned, in one line (e.g. the stock figure).",
    )


class SessionMetrics(BaseModel):
    """What actually crossed the wire in a session: evidence that audio went out and came back."""

    model_config = ConfigDict(extra="forbid")

    user_turns: int = 0
    spoken_turns: int = 0
    typed_turns: int = 0
    audio_in_bytes: int = Field(default=0, description="Microphone PCM sent to the model.")
    audio_in_seconds: float = 0.0
    audio_out_bytes: int = Field(default=0, description="Spoken reply PCM received from the model.")
    audio_out_seconds: float = 0.0
    user_transcript_chars: int = 0
    assistant_transcript_chars: int = 0
    tool_calls: int = 0
    model_turns_completed: int = 0
    model_notes: dict[str, int] = Field(
        default_factory=dict,
        description="Counts of what the model sent that the app does not act on, by kind "
        "(e.g. 'function_call_part:check_product_stock'). Diagnostics only; never words.",
    )


class SessionSummary(BaseModel):
    """What happened in one live session, in counts and tool outcomes only: never the words.

    Kept in memory when the session ends (``AssistantToolbox.session_summary``) for the free
    simulation script and tests. It is not saved anywhere: conversations are not recorded.
    """

    model_config = ConfigDict(extra="forbid")

    id: str
    mode: str
    started_at: AwareDatetime
    ended_at: AwareDatetime
    end_reason: str
    tool_calls: list[ToolCallNote] = Field(default_factory=list)
    metrics: SessionMetrics = Field(default_factory=SessionMetrics)
    untranscribed_turns: list[int] = Field(
        default_factory=list,
        description="Spoken turns for which no transcription of the user's words arrived.",
    )


HandoffDeliveryStatus = Literal["saved_locally", "delivered", "failed"]


class HandoffDelivery(BaseModel):
    """Where a handoff went. Only ``delivered`` means an external destination accepted it."""

    model_config = ConfigDict(extra="forbid")

    destination: Literal["local_queue", "webhook"]
    status: HandoffDeliveryStatus
    detail: str
    attempted_at: AwareDatetime | None = None


class HandoffRecord(BaseModel):
    """A confirmed handoff to a person: why and what the user wanted (no transcript: the
    conversation itself is not recorded)."""

    model_config = ConfigDict(extra="forbid")

    id: str = Field(pattern=r"^HO-\d{4,}$")
    reason: str
    intent: str
    urgency: HandoffUrgency
    pending_action: str | None = Field(
        default=None, description="Read-back of an action that was awaiting confirmation."
    )
    summary: str
    recorded_at: AwareDatetime
    session_id: str
    confirmed_via: ConfirmedVia
    confirmation_text: str | None
    delivery: HandoffDelivery


AuditEvent = Literal[
    "session_started",
    "session_ended",
    "tool_call",
    "action_proposed",
    "action_superseded",
    "action_confirmation_unclear",
    "action_cancelled",
    "action_expired",
    "action_executed",
    "action_failed",
    "handoff_delivery",
    "document_uploaded",
    "document_deleted",
    "dispatch_created",
    "dispatch_status_saved",
    "ticket_created",
    "webhook_delivery",
    "escalation_decided",
    "product_created",
    "customer_created",
]


class AuditEntry(BaseModel):
    model_config = ConfigDict(extra="forbid")

    seq: int = Field(ge=1)
    at: AwareDatetime
    session_id: str | None
    event: AuditEvent
    summary: str
    tool: str | None = None
    outcome: str | None = None
    action_id: str | None = None
    record_id: str | None = None


class DemoStoreState(BaseModel):
    model_config = ConfigDict(extra="forbid")

    version: Literal[1] = 1
    stock_adjustments: list[StockAdjustmentRecord] = Field(default_factory=list)
    workflow_runs: list[WorkflowRunRecord] = Field(default_factory=list)
    # Added for the demo-readiness milestone; older store files load with these empty. (Saved
    # session transcripts were removed; ``demo_store`` drops them from older files on load.)
    handoffs: list[HandoffRecord] = Field(default_factory=list)
    documents: list[UploadedDocument] = Field(default_factory=list)
    next_document_seq: int = Field(default=1, ge=1)
    # Added for dispatch logging, ticket creation and the generic webhook; older files load empty.
    dispatches: list[DispatchRecord] = Field(default_factory=list)
    next_dispatch_seq: int = Field(default=1, ge=1)
    dispatch_changes: list[DispatchChangeRecord] = Field(default_factory=list)
    tickets: list[TicketRecord] = Field(default_factory=list)
    next_ticket_seq: int = Field(default=1, ge=1)
    webhook_deliveries: list[WebhookDelivery] = Field(default_factory=list)
    next_delivery_seq: int = Field(default=1, ge=1)
    # Added for escalation decisions (voice or web); older files load empty.
    escalation_decisions: list[EscalationDecisionRecord] = Field(default_factory=list)
    # Added for products and customers people create; older files load with these empty.
    products: list[ProductRecord] = Field(default_factory=list)
    next_product_seq: int = Field(default=1, ge=1)
    customers: list[CustomerRecord] = Field(default_factory=list)
    next_customer_seq: int = Field(default=1, ge=1)
    audit: list[AuditEntry] = Field(default_factory=list)
    next_audit_seq: int = Field(default=1, ge=1)
    # When recent live sessions started, for the session caps (LIVE_VOICE_MAX_SESSIONS_PER_*).
    # Written only while a cap is set, and only the last 24 hours are kept.
    live_session_starts: list[AwareDatetime] = Field(default_factory=list)
