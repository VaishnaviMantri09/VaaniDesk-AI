"""Human handoff: pass the conversation to a person, with the reason and what the user wants.

Like every other write, a handoff is proposed, read back and executed only after the user's own
clear yes (or the Confirm button). Proposing it from the live page's "Hand off to a person"
button follows the same path: the button proposes, the card's Confirm executes.

Executing saves a ``HandoffRecord`` (reason, what the user wants and any action that was awaiting
confirmation; no transcript, since conversations are not recorded) in the local demo store, then
hands it to the configured destination (``app/services/integrations.py``): the local queue by
default, where nobody is contacted, or a webhook if ``HANDOFF_WEBHOOK_URL`` is set. One handoff
per session: a second one is refused, so a repeated yes cannot send it twice.
"""

from dataclasses import dataclass

from pydantic import ValidationError

from app.schemas.actions import (
    MAX_REASON_LENGTH,
    DemoStoreState,
    HandoffRequest,
    HandoffUrgency,
    ProposalInvalidInput,
    ProposalRejected,
)
from app.services.action_rules import describe_errors, normalize_text
from app.services.integrations import DestinationKind

PROPOSE_HANDOFF_TOOL = "propose_handoff"

BUTTON_REASON = "The user pressed Hand off to a person on the screen"
UNSTATED_INTENT = "Not stated yet"


@dataclass(frozen=True)
class HandoffPlan:
    reason: str
    intent: str
    urgency: HandoffUrgency
    destination: DestinationKind
    pending_readback: str | None

    def readback(self) -> str:
        where = (
            "It will be saved in the local demo handoff queue; no one is notified."
            if self.destination == "local_queue"
            else "It will be sent once to the configured handoff webhook."
        )
        urgent = " Marked urgent." if self.urgency == "urgent" else ""
        return (
            f"Hand this conversation to a person. Reason: {self.reason}. "
            f"What you need: {self.intent}.{urgent} {where}"
        )

    def details(self) -> dict[str, object]:
        return {
            "reason": self.reason,
            "intent": self.intent,
            "urgency": self.urgency,
            "destination": self.destination,
            "pending_action": self.pending_readback,
        }


def plan_handoff(
    arguments: object,
    state: DemoStoreState,
    *,
    session_id: str,
    destination: DestinationKind,
    pending_readback: str | None,
) -> HandoffPlan | ProposalInvalidInput | ProposalRejected:
    try:
        request = HandoffRequest.model_validate(arguments)
    except ValidationError as exc:
        return ProposalInvalidInput(errors=describe_errors(exc))

    reasons: list[str] = []
    reason = normalize_text(request.reason)
    # Only what the model states: the user's own words are not copied into the record.
    intent = normalize_text(request.intent) or UNSTATED_INTENT
    for label, value in (("reason", reason), ("intent", intent)):
        if len(value) > MAX_REASON_LENGTH:
            reasons.append(f"The {label} must be {MAX_REASON_LENGTH} characters or fewer.")
    earlier = next((h for h in state.handoffs if h.session_id == session_id), None)
    if earlier is not None:
        reasons.append(
            f"Handoff {earlier.id} for this conversation is already on record; it was not "
            "sent again."
        )
    if reasons:
        return ProposalRejected(reasons=reasons)
    return HandoffPlan(
        reason=reason,
        intent=intent,
        urgency=request.urgency,
        destination=destination,
        pending_readback=pending_readback,
    )
