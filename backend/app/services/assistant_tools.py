"""The assistant's tools for one conversation, and the confirmation gate in front of every write.

``AssistantToolbox`` is what a live session (Gemini, or the offline stand-in) calls. It owns:

- **Read-only tools.** ``check_product_stock`` (products saved in the local store, with confirmed
  field updates applied) and ``search_company_documents`` (SOPs uploaded to the local store). They
  answer at once.
- **Read-only operations lookups.** ``find_dispatches``, ``find_tickets`` and ``find_escalations``
  (``app/services/operations_tools.py``): everything saved in the local store.
- **Write proposals.** ``propose_stock_update``, ``propose_workflow``, ``propose_dispatch_update``,
  ``propose_ticket`` and ``propose_escalation_decision`` validate and return a read-back. Nothing
  is written. The proposal becomes the session's single *pending action*; a newer proposal
  replaces it (``superseded``). It expires after ``PENDING_ACTION_TTL``.
- **The confirmation gate.** ``confirm_pending_action`` executes only when the user's own words
  in their latest turn *after* the proposal classify as a clear yes
  (``app/services/confirmation.py``). The model asking is not enough: a "no" cancels, anything
  doubtful leaves the action pending and tells the model to ask again. The on-screen Confirm
  button (``confirm_from_button``) is the other way to say yes.
- **The audit trail.** Every tool call and every step of an action's life is appended to the
  local demo store's audit log. A confirmed action and its audit entry are saved together.
- **The session log.** Counts only: turns, tool calls and audio counters of the session
  (``app/services/session_log.py``), kept in memory as ``session_summary`` when it ends. The
  conversation is not recorded: no transcript or audio is saved, and handoffs carry none.

Executing an action writes only to the local demo store. Nothing reaches a real inventory,
purchasing or messaging system. The one exception is a confirmed human handoff when
``HANDOFF_WEBHOOK_URL`` is set: it is also POSTed once to that URL (``integrations.py``).

Not thread-safe: one toolbox per conversation, called from that conversation's task only.
"""

import logging
import secrets
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Literal

from pydantic import BaseModel, ConfigDict, ValidationError

from app.schemas.actions import (
    ActionCancelled,
    ActionExecuted,
    ActionExpired,
    ActionFailed,
    ActionIdRequest,
    ActionKind,
    ActionNotConfirmed,
    AuditEvent,
    ConfirmedVia,
    DemoStoreState,
    HandoffDelivery,
    HandoffRecord,
    NoPendingAction,
    ProposalInvalidInput,
    ProposalNeedsConfirmation,
    ProposalRejected,
    SessionSummary,
)
from app.schemas.live import DEFAULT_LIVE_LANGUAGE, LiveLanguage
from app.services.action_rules import (
    STATUS_WORDS,
    ActionNoLongerValid,
    describe_errors,
    quantity_text,
)
from app.services.confirmation import classify_confirmation
from app.services.demo_store import DemoStore, DemoStoreError, append_audit
from app.services.field_updates import (
    PROPOSE_STOCK_UPDATE_TOOL,
    StockUpdatePlan,
    commit_stock_update,
    current_products,
    plan_stock_update,
)
from app.services.handoff import BUTTON_REASON, PROPOSE_HANDOFF_TOOL, HandoffPlan, plan_handoff
from app.services.integrations import DeliveryOutcome, HandoffDestination, LocalHandoffQueue
from app.services.inventory import (
    CHECK_PRODUCT_STOCK_TOOL,
    check_product_stock,
    stock_result_summary,
)
from app.services.knowledge import SEARCH_COMPANY_DOCUMENTS_TOOL, search_company_documents
from app.services.operations_tools import (
    FIND_DISPATCHES_TOOL,
    FIND_ESCALATIONS_TOOL,
    FIND_TICKETS_TOOL,
    PROPOSE_DISPATCH_UPDATE_TOOL,
    PROPOSE_ESCALATION_DECISION_TOOL,
    PROPOSE_TICKET_TOOL,
    CommitContext,
    DispatchUpdatePlan,
    EscalationDecisionPlan,
    OperationPlan,
    TicketPlan,
    commit_operation,
    find_dispatches,
    find_escalations,
    find_tickets,
    plan_dispatch_update,
    plan_escalation_decision,
    plan_ticket,
)
from app.services.session_log import SessionLog
from app.services.webhooks import WebhookSender, attempt_delivery
from app.services.workflows import (
    PROPOSE_WORKFLOW_TOOL,
    WORKFLOW_DESCRIPTIONS,
    WORKFLOW_NAMES,
    WorkflowPlan,
    commit_workflow,
    plan_workflow,
)

logger = logging.getLogger(__name__)

CONFIRM_PENDING_ACTION_TOOL = "confirm_pending_action"
CANCEL_PENDING_ACTION_TOOL = "cancel_pending_action"

PENDING_ACTION_TTL = timedelta(minutes=2)
"""How long a read-back stays open for a yes."""

MAX_CONFIRMATION_TEXT = 200
"""Longest confirmation wording kept on a record."""

ToolResult = dict[str, object]
"""A tool result as JSON-ready data, sent back to the model as the function response."""

Plan = StockUpdatePlan | WorkflowPlan | HandoffPlan | OperationPlan
OPERATION_PLANS = (DispatchUpdatePlan, TicketPlan, EscalationDecisionPlan)


class ToolData(BaseModel):
    """A lookup or "which one?" result that is plain data (e.g. a list of dispatches)."""

    model_config = ConfigDict(extra="allow")


class ToolError(BaseModel):
    """The tool could not run (unknown tool, or the demo store is unreadable)."""

    outcome: Literal["error"] = "error"
    message: str


@dataclass(frozen=True)
class ToolDeclaration:
    """One function the model may call. ``parameters`` is a JSON Schema object."""

    name: str
    description: str
    parameters: Mapping[str, object]


@dataclass(frozen=True)
class PendingAction:
    action_id: str
    plan: Plan
    readback: str
    proposed_at: datetime
    expires_at: datetime
    proposed_in_turn: int

    @property
    def kind(self) -> ActionKind:
        if isinstance(self.plan, OPERATION_PLANS):
            return self.plan.kind
        if isinstance(self.plan, StockUpdatePlan):
            return "stock_update"
        return "handoff" if isinstance(self.plan, HandoffPlan) else "workflow"

    def view(self) -> ToolResult:
        """What the browser shows on the confirmation card."""
        return {
            "action_id": self.action_id,
            "kind": self.kind,
            "readback": self.readback,
            "details": self.plan.details(),
            "expires_at": self.expires_at.isoformat(),
        }


def _new_action_id() -> str:
    return f"ACT-{secrets.token_hex(4).upper()}"


class AssistantToolbox:
    def __init__(
        self,
        store: DemoStore,
        session_id: str,
        *,
        ttl: timedelta = PENDING_ACTION_TTL,
        new_action_id: Callable[[], str] = _new_action_id,
        mode: str = "offline",
        handoff_destination: HandoffDestination | None = None,
        language: LiveLanguage = DEFAULT_LIVE_LANGUAGE,
        webhook_sender: WebhookSender | None = None,
    ) -> None:
        self._store = store
        self._language = language
        self._webhook_sender = webhook_sender
        self._session_id = session_id
        self._ttl = ttl
        self._new_action_id = new_action_id
        self._handoff_destination = handoff_destination or LocalHandoffQueue()
        self._pending: PendingAction | None = None
        self._turn = 0
        self._turn_text: dict[int, str] = {}
        self.log = SessionLog(session_id, mode, store.clock())
        self.session_summary: SessionSummary | None = None
        """Counts for the ended session (set by ``end``); in memory only, never saved."""
        self._handlers: dict[str, Callable[[object], BaseModel]] = {
            CHECK_PRODUCT_STOCK_TOOL: self._check_stock,
            SEARCH_COMPANY_DOCUMENTS_TOOL: self._search_documents,
            PROPOSE_STOCK_UPDATE_TOOL: self._propose_stock_update,
            PROPOSE_WORKFLOW_TOOL: self._propose_workflow,
            PROPOSE_HANDOFF_TOOL: self._propose_handoff,
            FIND_DISPATCHES_TOOL: lambda a: ToolData.model_validate(
                find_dispatches(a, self._snapshot())
            ),
            FIND_TICKETS_TOOL: lambda a: ToolData.model_validate(find_tickets(a, self._snapshot())),
            FIND_ESCALATIONS_TOOL: lambda a: ToolData.model_validate(
                find_escalations(a, self._snapshot())
            ),
            PROPOSE_DISPATCH_UPDATE_TOOL: lambda a: self._propose_operation(
                plan_dispatch_update(a, self._snapshot()), PROPOSE_DISPATCH_UPDATE_TOOL
            ),
            PROPOSE_TICKET_TOOL: lambda a: self._propose_operation(
                plan_ticket(a, self._snapshot(), self._language), PROPOSE_TICKET_TOOL
            ),
            PROPOSE_ESCALATION_DECISION_TOOL: lambda a: self._propose_operation(
                plan_escalation_decision(a, self._snapshot()), PROPOSE_ESCALATION_DECISION_TOOL
            ),
            CONFIRM_PENDING_ACTION_TOOL: self._confirm_by_voice,
            CANCEL_PENDING_ACTION_TOOL: self._cancel_by_tool,
        }

    @property
    def session_id(self) -> str:
        return self._session_id

    @property
    def pending(self) -> PendingAction | None:
        return self._pending

    @property
    def turn(self) -> int:
        """The current user turn (0 before the first one)."""
        return self._turn

    @property
    def handoff_destination(self) -> HandoffDestination:
        return self._handoff_destination

    # --- Session lifecycle ---

    def start(self, summary: str) -> None:
        self._audit("session_started", summary)

    def end(self, summary: str, end_reason: str | None = None) -> ActionCancelled | None:
        """Cancels any pending action (nothing is executed on the way out) and logs the end.
        The session's counts stay in memory as ``session_summary``; the conversation itself is
        not saved."""
        cancelled = None
        if self._pending is not None:
            cancelled = self._cancel(self._pending, "session_ended")
        self._audit("session_ended", summary)
        self.session_summary = self.log.summary(self._store.clock(), end_reason or summary)
        return cancelled

    # --- What the user said (the only evidence a yes is the user's) ---

    def begin_user_turn(self, *, spoken: bool = False) -> None:
        """A new user turn starts: a push-to-talk press, or one typed message."""
        self._turn += 1
        self._turn_text[self._turn] = ""
        for turn in [t for t in self._turn_text if t < self._turn - 4]:
            del self._turn_text[turn]
        self.log.user_turn(spoken=spoken, turn=self._turn)

    def add_user_transcript(self, text: str) -> None:
        """Appends transcribed (or typed) user words to the current turn, exactly as received.
        Kept only for a few turns, in memory, to judge a spoken yes; never saved."""
        if self._turn == 0:
            self.begin_user_turn()
        self._turn_text[self._turn] = self._turn_text.get(self._turn, "") + text
        self.log.add("user", text, self._turn)

    def add_assistant_transcript(self, text: str) -> None:
        self.log.add("assistant", text, self._turn)

    def awaits_reply_to(self, action_id: str) -> bool:
        """``action_id`` is pending and the user has started a turn since it was read back, so
        their words in that turn are the reply ``confirm_pending_action`` will judge."""
        pending = self._pending
        return (
            pending is not None
            and pending.action_id == action_id
            and self._turn > pending.proposed_in_turn
        )

    # --- Tools ---

    def call_tool(self, name: str, arguments: object) -> ToolResult:
        """Runs one tool call from the model. Always returns a result, never raises."""
        handler = self._handlers.get(name)
        if handler is None:
            result: BaseModel = ToolError(message=f"Unknown tool {name!r}.")
        else:
            try:
                result = handler(arguments)
            except DemoStoreError as exc:
                logger.error("Tool %s failed: %s", name, exc)
                result = ToolError(
                    message="The local demo store could not be read or saved, so this cannot "
                    "be done right now. Nothing was changed."
                )
            except Exception as exc:  # a bug in a tool must not end the session unanswered
                # The type only: an exception's message may quote the arguments (user words).
                logger.error("Tool %s raised %s", name, type(exc).__name__)
                result = ToolError(
                    message="The tool failed unexpectedly. Tell the user it could not be done "
                    "right now; do not say it worked and do not retry on your own."
                )
        data = result.model_dump(mode="json")
        summary = stock_result_summary(data) if name == CHECK_PRODUCT_STOCK_TOOL else None
        self.log.tool(self._turn, name, str(data.get("outcome")), summary)
        self._audit(
            "tool_call",
            f"{name} -> {data.get('outcome')}",
            tool=name,
            outcome=str(data.get("outcome")),
        )
        return data

    def propose_handoff_from_button(self) -> ProposalNeedsConfirmation | ProposalRejected:
        """The "Hand off to a person" button: proposes a handoff (it still needs Confirm)."""
        result = self._propose_handoff({"reason": BUTTON_REASON})
        assert isinstance(result, ProposalNeedsConfirmation | ProposalRejected)
        self._audit(
            "tool_call",
            f"{PROPOSE_HANDOFF_TOOL} (button) -> {result.outcome}",
            tool=PROPOSE_HANDOFF_TOOL,
            outcome=result.outcome,
        )
        return result

    def confirm_from_button(
        self, action_id: str
    ) -> ActionExecuted | ActionExpired | NoPendingAction | ActionFailed:
        """The user pressed Confirm on the card for ``action_id``."""
        pending = self._live_pending(action_id)
        if not isinstance(pending, PendingAction):
            return pending
        return self._execute(pending, "button", None)

    def cancel_from_button(
        self, action_id: str
    ) -> ActionCancelled | ActionExpired | NoPendingAction:
        pending = self._live_pending(action_id)
        if not isinstance(pending, PendingAction):
            return pending
        return self._cancel(pending, "cancelled")

    def expire_if_due(self) -> ActionExpired | None:
        """Drops the pending action once its time is up. Call it periodically."""
        if self._pending is not None and self._store.clock() >= self._pending.expires_at:
            return self._expire(self._pending)
        return None

    # --- Tool handlers ---

    def _snapshot(self) -> DemoStoreState:
        return self._store.snapshot()

    def _check_stock(self, arguments: object) -> BaseModel:
        return check_product_stock(arguments, current_products(self._snapshot()))

    def _search_documents(self, arguments: object) -> BaseModel:
        return search_company_documents(arguments, uploaded=self._snapshot().documents)

    def _propose_handoff(self, arguments: object) -> BaseModel:
        planned = plan_handoff(
            arguments,
            self._snapshot(),
            session_id=self._session_id,
            destination=self._handoff_destination.kind,
            pending_readback=self._pending.readback if self._pending else None,
        )
        if not isinstance(planned, HandoffPlan):
            return planned
        return self._hold(planned, PROPOSE_HANDOFF_TOOL)

    def _propose_stock_update(self, arguments: object) -> BaseModel:
        state = self._snapshot()
        planned = plan_stock_update(arguments, current_products(state))
        if not isinstance(planned, StockUpdatePlan):
            return planned
        return self._hold(planned, PROPOSE_STOCK_UPDATE_TOOL)

    def _propose_workflow(self, arguments: object) -> BaseModel:
        state = self._snapshot()
        planned = plan_workflow(arguments, current_products(state), state)
        if not isinstance(planned, WorkflowPlan):
            return planned
        return self._hold(planned, PROPOSE_WORKFLOW_TOOL)

    def _propose_operation(self, planned: object, tool: str) -> BaseModel:
        if isinstance(planned, OPERATION_PLANS):
            return self._hold(planned, tool)
        if isinstance(planned, BaseModel):
            return planned
        return ToolData.model_validate(planned)

    def _confirm_by_voice(self, arguments: object) -> BaseModel:
        request = _action_id_request(arguments)
        if isinstance(request, ProposalInvalidInput):
            return request
        pending = self._live_pending(request.action_id)
        if not isinstance(pending, PendingAction):
            return pending

        reply = self._reply_since(pending)
        intent = classify_confirmation(reply)
        if intent == "deny":
            return self._cancel(pending, "user_declined")
        if intent == "unclear":
            reason: Literal["no_reply_heard", "unclear_reply"] = (
                "no_reply_heard" if not (reply or "").strip() else "unclear_reply"
            )
            self._audit(
                "action_confirmation_unclear",
                f"{pending.action_id}: {reason.replace('_', ' ')}; asking again",
                tool=CONFIRM_PENDING_ACTION_TOOL,
                outcome="not_confirmed",
                action_id=pending.action_id,
            )
            return ActionNotConfirmed(
                action_id=pending.action_id,
                reason=reason,
                readback=pending.readback,
                expires_at=pending.expires_at,
            )
        assert reply is not None
        return self._execute(pending, "voice", " ".join(reply.split())[:MAX_CONFIRMATION_TEXT])

    def _cancel_by_tool(self, arguments: object) -> BaseModel:
        request = _action_id_request(arguments)
        if isinstance(request, ProposalInvalidInput):
            return request
        pending = self._live_pending(request.action_id)
        if not isinstance(pending, PendingAction):
            return pending
        return self._cancel(pending, "cancelled")

    # --- Pending action life cycle ---

    def _hold(self, plan: Plan, tool: str) -> ProposalNeedsConfirmation:
        replaced = self._pending
        if replaced is not None:
            self._pending = None
            self._audit(
                "action_superseded",
                f"{replaced.action_id} replaced by a new proposal before confirmation",
                tool=tool,
                outcome="superseded",
                action_id=replaced.action_id,
            )
        now = self._store.clock()
        pending = PendingAction(
            action_id=self._new_action_id(),
            plan=plan,
            readback=plan.readback(),
            proposed_at=now,
            expires_at=now + self._ttl,
            proposed_in_turn=self._turn,
        )
        self._pending = pending
        self._audit(
            "action_proposed",
            f"{pending.action_id} ({pending.kind}): {pending.readback}",
            tool=tool,
            outcome="needs_confirmation",
            action_id=pending.action_id,
        )
        return ProposalNeedsConfirmation(
            action_id=pending.action_id,
            kind=pending.kind,
            readback=pending.readback,
            details=plan.details(),
            expires_at=pending.expires_at,
            replaces_action_id=replaced.action_id if replaced else None,
        )

    def _live_pending(self, action_id: str) -> PendingAction | ActionExpired | NoPendingAction:
        pending = self._pending
        if pending is None or pending.action_id != action_id:
            return NoPendingAction(
                requested_action_id=action_id,
                pending_action_id=pending.action_id if pending else None,
            )
        if self._store.clock() >= pending.expires_at:
            return self._expire(pending)
        return pending

    def _reply_since(self, pending: PendingAction) -> str | None:
        """The user's latest turn after the proposal: what they said to the read-back."""
        later = [t for t in self._turn_text if t > pending.proposed_in_turn]
        return self._turn_text[max(later)] if later else None

    def _execute(
        self, pending: PendingAction, via: ConfirmedVia, text: str | None
    ) -> ActionExecuted | ActionFailed:
        self._pending = None
        plan = pending.plan
        delivery_ids: list[str] = []

        def record(state: DemoStoreState) -> ActionExecuted:
            at = self._store.clock()
            if isinstance(plan, OPERATION_PLANS):
                committed = commit_operation(
                    state,
                    plan,
                    CommitContext(
                        now=at,
                        session_id=self._session_id,
                        webhook_configured=self._webhook_sender is not None,
                    ),
                )
                if committed.delivery is not None and committed.delivery.status == "pending":
                    delivery_ids.append(committed.delivery.id)
                result = ActionExecuted(
                    action_id=pending.action_id,
                    kind=plan.kind,
                    record_id=committed.record_id,
                    execution="local-demo",
                    summary=committed.summary,
                    effects=committed.effects,
                    confirmed_via=via,
                )
            elif isinstance(plan, HandoffPlan):
                result = self._record_handoff(state, plan, pending, at, via, text)
            elif isinstance(plan, StockUpdatePlan):
                adjustment = commit_stock_update(
                    state,
                    plan,
                    at=at,
                    session_id=self._session_id,
                    confirmed_via=via,
                    confirmation_text=text,
                )
                unit = adjustment.unit
                status = (
                    f", now {STATUS_WORDS[adjustment.status_after]}"
                    if adjustment.status_after != adjustment.status_before
                    else ""
                )
                result = ActionExecuted(
                    action_id=pending.action_id,
                    kind="stock_update",
                    record_id=adjustment.id,
                    execution=adjustment.execution,
                    summary=(
                        f"{adjustment.product_name}: stock changed from "
                        f"{quantity_text(adjustment.previous_qty, unit)} to "
                        f"{quantity_text(adjustment.resulting_qty, unit)}{status}"
                    ),
                    effects=[
                        f"Stock update {adjustment.id} saved in the local demo store.",
                        "No external inventory system was changed.",
                    ],
                    confirmed_via=via,
                )
            else:
                run = commit_workflow(
                    state,
                    plan,
                    at=at,
                    session_id=self._session_id,
                    confirmed_via=via,
                    confirmation_text=text,
                )
                result = ActionExecuted(
                    action_id=pending.action_id,
                    kind="workflow",
                    record_id=run.id,
                    execution=run.execution,
                    summary=run.summary,
                    effects=run.effects,
                    confirmed_via=via,
                )
            append_audit(
                state,
                at,
                "action_executed",
                f"{pending.action_id} -> {result.record_id} (confirmed by {via}): {result.summary}",
                session_id=self._session_id,
                tool=CONFIRM_PENDING_ACTION_TOOL if via == "voice" else None,
                outcome="executed",
                action_id=pending.action_id,
                record_id=result.record_id,
            )
            return result

        try:
            executed = self._store.transact(record)
        except ActionNoLongerValid as exc:
            reasons = exc.reasons
        except DemoStoreError as exc:
            logger.error("Could not save action %s: %s", pending.action_id, exc)
            reasons = ["The local demo store could not be saved, so nothing was recorded."]
        else:
            if delivery_ids:
                return self._send_webhook(executed, delivery_ids[0])
            return self._execute_tail(plan, executed)
        self._audit(
            "action_failed",
            f"{pending.action_id}: {'; '.join(reasons)}",
            outcome="failed",
            action_id=pending.action_id,
        )
        return ActionFailed(action_id=pending.action_id, reasons=reasons)

    def _send_webhook(self, executed: ActionExecuted, delivery_id: str) -> ActionExecuted:
        """After a dispatch change or ticket is saved: one POST to the generic webhook."""
        assert self._webhook_sender is not None
        try:
            view = attempt_delivery(self._store, self._webhook_sender, delivery_id)
        except Exception as exc:  # a delivery problem must not lose the saved record
            logger.error("Webhook delivery failed: %s", type(exc).__name__)
            return executed
        if view.status == "delivered":
            return executed.model_copy(
                update={
                    "execution": "webhook",
                    "effects": [*executed.effects, "Also sent to the configured webhook."],
                }
            )
        return executed.model_copy(
            update={"effects": [*executed.effects, "Sending it to the webhook failed."]}
        )

    def _execute_tail(self, plan: Plan, executed: ActionExecuted) -> ActionExecuted:
        """After the record is saved: deliver a handoff to its destination (once, no retries)."""
        if not isinstance(plan, HandoffPlan) or plan.destination == "local_queue":
            return executed
        handoff = next(h for h in self._snapshot().handoffs if h.id == executed.record_id)
        try:
            outcome = self._handoff_destination.deliver(_handoff_payload(handoff))
        except Exception as exc:  # an adapter bug must not lose the saved record
            logger.error("Handoff delivery failed: %s", type(exc).__name__)
            outcome = DeliveryOutcome(
                "failed", "The handoff could not be sent; it is saved locally."
            )
        at = self._store.clock()

        def update(state: DemoStoreState) -> None:
            for index, record in enumerate(state.handoffs):
                if record.id == handoff.id:
                    delivery = record.delivery.model_copy(
                        update={
                            "status": outcome.status,
                            "detail": outcome.detail,
                            "attempted_at": at,
                        }
                    )
                    state.handoffs[index] = record.model_copy(update={"delivery": delivery})
            append_audit(
                state,
                at,
                "handoff_delivery",
                f"{handoff.id} -> webhook: {outcome.status}",
                session_id=self._session_id,
                outcome=outcome.status,
                record_id=handoff.id,
            )

        try:
            self._store.transact(update)
        except DemoStoreError as exc:
            logger.error("Handoff delivery result not saved: %s", exc)
        return executed.model_copy(
            update={
                "execution": "webhook" if outcome.status == "delivered" else "local-demo",
                "effects": [executed.effects[0], outcome.detail],
            }
        )

    def _record_handoff(
        self,
        state: DemoStoreState,
        plan: HandoffPlan,
        pending: PendingAction,
        at: datetime,
        via: ConfirmedVia,
        text: str | None,
    ) -> ActionExecuted:
        # Re-check at commit time: one handoff per session.
        if any(h.session_id == self._session_id for h in state.handoffs):
            raise ActionNoLongerValid(["A handoff for this conversation is already on record."])
        handoff_id = f"HO-{len(state.handoffs) + 1:04d}"
        local = plan.destination == "local_queue"
        outcome = self._handoff_destination.deliver({}) if local else None
        summary = f"Handoff to a person: {plan.reason}" + (
            " (urgent)" if plan.urgency == "urgent" else ""
        )
        state.handoffs.append(
            HandoffRecord(
                id=handoff_id,
                reason=plan.reason,
                intent=plan.intent,
                urgency=plan.urgency,
                pending_action=plan.pending_readback,
                summary=summary,
                recorded_at=at,
                session_id=self._session_id,
                confirmed_via=via,
                confirmation_text=text,
                delivery=HandoffDelivery(
                    destination=plan.destination,
                    status="saved_locally",
                    detail=(
                        outcome.detail
                        if outcome
                        else "Saved locally; being sent to the configured handoff webhook."
                    ),
                    attempted_at=None if local else at,
                ),
            )
        )
        return ActionExecuted(
            action_id=pending.action_id,
            kind="handoff",
            record_id=handoff_id,
            execution="local-demo",
            summary=summary,
            effects=[
                f"Handoff {handoff_id} saved in the local demo store (reason and need only; "
                "the conversation is not recorded).",
                outcome.detail if outcome else "Sending to the configured handoff webhook.",
            ],
            confirmed_via=via,
        )

    def _cancel(
        self,
        pending: PendingAction,
        reason: Literal["user_declined", "cancelled", "session_ended"],
    ) -> ActionCancelled:
        self._pending = None
        self._audit(
            "action_cancelled",
            f"{pending.action_id}: {reason.replace('_', ' ')}; nothing was written",
            outcome="cancelled",
            action_id=pending.action_id,
        )
        return ActionCancelled(action_id=pending.action_id, reason=reason)

    def _expire(self, pending: PendingAction) -> ActionExpired:
        self._pending = None
        self._audit(
            "action_expired",
            f"{pending.action_id}: no confirmation within {int(self._ttl.total_seconds())} "
            "seconds; nothing was written",
            outcome="expired",
            action_id=pending.action_id,
        )
        return ActionExpired(action_id=pending.action_id)

    def _audit(
        self,
        event: AuditEvent,
        summary: str,
        *,
        tool: str | None = None,
        outcome: str | None = None,
        action_id: str | None = None,
    ) -> None:
        """Best effort: a broken store must not end the conversation, so failures are logged."""
        try:
            self._store.audit(
                event,
                summary,
                session_id=self._session_id,
                tool=tool,
                outcome=outcome,
                action_id=action_id,
            )
        except DemoStoreError as exc:
            logger.error("Audit entry %s not saved: %s", event, exc)


def _handoff_payload(handoff: HandoffRecord) -> dict[str, object]:
    """What a webhook receives: the handoff request, without any conversation text."""
    return {
        "type": "vaanidesk.handoff",
        "demo": True,
        "note": "From a VaaniDesk assistant session running locally.",
        "handoff_id": handoff.id,
        "session_id": handoff.session_id,
        "recorded_at": handoff.recorded_at.isoformat(),
        "reason": handoff.reason,
        "intent": handoff.intent,
        "urgency": handoff.urgency,
        "pending_action": handoff.pending_action,
    }


def _action_id_request(arguments: object) -> ActionIdRequest | ProposalInvalidInput:
    try:
        return ActionIdRequest.model_validate(arguments)
    except ValidationError as exc:
        return ProposalInvalidInput(errors=describe_errors(exc))


# --- Declarations sent to the model ---

_PRODUCT = {
    "type": "string",
    "description": "The product as the user named it: a name, a SKU or a product ID.",
}

TOOL_DECLARATIONS: tuple[ToolDeclaration, ...] = (
    ToolDeclaration(
        name=CHECK_PRODUCT_STOCK_TOOL,
        description=(
            "Look up the current stock of one product in the inventory (including confirmed "
            "field updates). Use it for every stock question; never guess a figure. "
            "If the result is ambiguous, ask the user which listed product they mean."
        ),
        parameters={
            "type": "object",
            "properties": {
                "query": {
                    "type": "string",
                    "description": (
                        "The product as the user named it: its name, its SKU or its product "
                        "ID (such as 'PRD-0001')."
                    ),
                }
            },
            "required": ["query"],
        },
    ),
    ToolDeclaration(
        name=SEARCH_COMPANY_DOCUMENTS_TOOL,
        description=(
            "Search the company's SOP documents (the ones uploaded on the Knowledge page) for a "
            "policy or procedure question. Answer only from the returned passages and name the "
            "document and section. If the outcome is not_found, say the documents do not cover "
            "it; do not answer from general knowledge."
        ),
        parameters={
            "type": "object",
            "properties": {
                "question": {
                    "type": "string",
                    "description": "The user's question, in English.",
                }
            },
            "required": ["question"],
        },
    ),
    ToolDeclaration(
        name=PROPOSE_STOCK_UPDATE_TOOL,
        description=(
            "Propose an inventory adjustment the user reported: stock received (add), issued "
            "(remove), or a physical count that sets the figure. This does not change "
            "anything: it returns a readback and an action_id. "
            "Read the readback to the user word for word and ask them to say yes or no. Ask for "
            "any missing detail (product, quantity, reason) before calling."
        ),
        parameters={
            "type": "object",
            "properties": {
                "product": _PRODUCT,
                "adjustment": {
                    "type": "string",
                    "enum": ["received", "issued", "correction"],
                    "description": (
                        "received: stock came in. issued: stock went out. correction: a "
                        "physical count that replaces the current figure."
                    ),
                },
                "quantity": {"type": "integer", "minimum": 0, "maximum": 100000},
                "reason": {
                    "type": "string",
                    "description": "Why, in the user's words, e.g. 'supplier delivery'.",
                },
            },
            "required": ["product", "adjustment", "quantity", "reason"],
        },
    ),
    ToolDeclaration(
        name=PROPOSE_WORKFLOW_TOOL,
        description=(
            "Propose starting an operational workflow. This does not start it: it returns a "
            "readback and an action_id. Read the readback to the user and ask them to say yes or "
            "no. Workflows: "
            + " ".join(f"{name}: {WORKFLOW_DESCRIPTIONS[name]}" for name in WORKFLOW_NAMES)
        ),
        parameters={
            "type": "object",
            "properties": {
                "workflow": {"type": "string", "enum": list(WORKFLOW_NAMES)},
                "product": _PRODUCT,
                "quantity": {
                    "type": "integer",
                    "minimum": 1,
                    "maximum": 100000,
                    "description": "Quantity to order (reorder_request only).",
                },
                "note": {"type": "string", "description": "Optional note from the user."},
            },
            "required": ["workflow", "product"],
        },
    ),
    ToolDeclaration(
        name=PROPOSE_HANDOFF_TOOL,
        description=(
            "Propose handing the conversation to a person (a supervisor), when the user asks for "
            "a human, is upset, or needs something you cannot do. This does not hand off yet: it "
            "returns a readback and an action_id; read it to the user and ask yes or no. The "
            "conversation is not recorded or attached, so give the intent: what the user wants "
            "done, in English."
        ),
        parameters={
            "type": "object",
            "properties": {
                "reason": {
                    "type": "string",
                    "description": "Why a person is needed, in a short phrase.",
                },
                "intent": {
                    "type": "string",
                    "description": "What the user wants done, in one sentence.",
                },
                "urgency": {"type": "string", "enum": ["normal", "urgent"]},
            },
            "required": ["reason"],
        },
    ),
    ToolDeclaration(
        name=FIND_DISPATCHES_TOOL,
        description=(
            "Look up dispatches (deliveries): one by its ID or order number, a customer's "
            "dispatches, or a list by status. With no arguments it lists active dispatches. Each "
            "result has the current status, whether it is delayed, the delivery person, which "
            "statuses it can change to and any open escalation. Use it for every question about "
            "a delivery or dispatch; never guess."
        ),
        parameters={
            "type": "object",
            "properties": {
                "dispatch": {
                    "type": "string",
                    "description": "Dispatch ID or order number as digits, e.g. 'DSP-1045', "
                    "'1045' or 'SO-0423'.",
                },
                "customer": {
                    "type": "string",
                    "description": "Customer name (in English letters) or customer ID.",
                },
                "status": {
                    "type": "string",
                    "enum": [
                        "active",
                        "delayed",
                        "scheduled",
                        "packed",
                        "in-transit",
                        "delivered",
                        "cancelled",
                        "all",
                    ],
                },
            },
        },
    ),
    ToolDeclaration(
        name=PROPOSE_DISPATCH_UPDATE_TOOL,
        description=(
            "Propose changing a dispatch's status: packed, in-transit (out for delivery), "
            "delivered or cancelled. Cancelling needs a reason; ask for it first. This changes "
            "nothing yet: it returns a readback and an action_id. Read it back and ask yes or no."
        ),
        parameters={
            "type": "object",
            "properties": {
                "dispatch": {
                    "type": "string",
                    "description": "Dispatch ID or order number as digits, e.g. 'DSP-1045'.",
                },
                "new_status": {
                    "type": "string",
                    "enum": ["packed", "in-transit", "delivered", "cancelled"],
                },
                "reason": {
                    "type": "string",
                    "description": "Why, in English (required to cancel).",
                },
            },
            "required": ["dispatch", "new_status"],
        },
    ),
    ToolDeclaration(
        name=FIND_TICKETS_TOOL,
        description=(
            "Look up support tickets: one by ID, a customer's tickets, or a list by status "
            "(default: open tickets). Includes tickets raised in this demo."
        ),
        parameters={
            "type": "object",
            "properties": {
                "ticket": {"type": "string", "description": "Ticket ID, e.g. 'TKT-2041'."},
                "customer": {"type": "string", "description": "Customer name or ID."},
                "status": {
                    "type": "string",
                    "enum": [
                        "open",
                        "all",
                        "in-progress",
                        "waiting-on-customer",
                        "resolved",
                        "closed",
                    ],
                },
            },
        },
    ),
    ToolDeclaration(
        name=PROPOSE_TICKET_TOOL,
        description=(
            "Propose raising a support ticket (a complaint or request) for a customer. Collect "
            "the customer and the problem first; pick the category and priority from what the "
            "user said (ask only if unclear). This changes nothing yet: it returns a readback "
            "and an action_id. Read it back and ask yes or no. If the outcome is "
            "ambiguous_customer, ask which listed customer they mean; if it is no_customers, "
            "say that no customers are saved yet."
        ),
        parameters={
            "type": "object",
            "properties": {
                "customer": {
                    "type": "string",
                    "description": "Customer name (in English letters) or customer ID.",
                },
                "subject": {
                    "type": "string",
                    "description": "A short title in English, e.g. 'Wrong cable length'.",
                },
                "description": {
                    "type": "string",
                    "description": "What happened, in English, in one or two sentences.",
                },
                "category": {
                    "type": "string",
                    "enum": [
                        "delivery",
                        "product-quality",
                        "billing",
                        "returns",
                        "order-change",
                        "general",
                    ],
                },
                "priority": {"type": "string", "enum": ["low", "medium", "high", "urgent"]},
                "dispatch": {
                    "type": "string",
                    "description": "A related dispatch ID, if the user named one.",
                },
            },
            "required": ["customer", "subject"],
        },
    ),
    ToolDeclaration(
        name=FIND_ESCALATIONS_TOOL,
        description=(
            "Look up escalations (cases waiting for a supervisor): one by ID, those about a "
            "dispatch, ticket or customer, or a list by status (default: open, i.e. pending or "
            "acknowledged). Each result has the reason, what it is about, the supervisor and "
            "which decisions are possible. Use it to investigate before deciding."
        ),
        parameters={
            "type": "object",
            "properties": {
                "escalation": {
                    "type": "string",
                    "description": "Escalation ID as digits, e.g. 'ESC-0031' or '31'.",
                },
                "related_to": {
                    "type": "string",
                    "description": "A dispatch or ticket ID, or a customer name.",
                },
                "status": {
                    "type": "string",
                    "enum": ["open", "pending", "acknowledged", "resolved", "dismissed", "all"],
                },
            },
        },
    ),
    ToolDeclaration(
        name=PROPOSE_ESCALATION_DECISION_TOOL,
        description=(
            "Propose a decision on an escalation: acknowledge it, resolve it (solve it) or "
            "dismiss it. Resolving needs a note saying what was decided; dismissing needs a "
            "reason; ask for it first. Decided in the name of the signed-in owner. This changes "
            "nothing yet: it returns a readback and an action_id. Read it back and ask yes or no."
        ),
        parameters={
            "type": "object",
            "properties": {
                "escalation": {
                    "type": "string",
                    "description": "Escalation ID as digits, e.g. 'ESC-0031'.",
                },
                "decision": {"type": "string", "enum": ["acknowledge", "resolve", "dismiss"]},
                "note": {
                    "type": "string",
                    "description": "What was decided, or why it is dismissed, in English.",
                },
            },
            "required": ["escalation", "decision"],
        },
    ),
    ToolDeclaration(
        name=CONFIRM_PENDING_ACTION_TOOL,
        description=(
            "Call after the user answers a readback with yes. The backend checks the user's own "
            "words: only a clear yes executes. If the outcome is not_confirmed, ask again; if "
            "cancelled, tell the user nothing was changed. Say an action is done only when the "
            "outcome is executed, and mention that it was saved in the local demo only."
        ),
        parameters={
            "type": "object",
            "properties": {"action_id": {"type": "string"}},
            "required": ["action_id"],
        },
    ),
    ToolDeclaration(
        name=CANCEL_PENDING_ACTION_TOOL,
        description="Cancel the pending action when the user says no or changes their mind.",
        parameters={
            "type": "object",
            "properties": {"action_id": {"type": "string"}},
            "required": ["action_id"],
        },
    ),
)
