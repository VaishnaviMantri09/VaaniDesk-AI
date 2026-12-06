"""The offline stand-in for the model (``LIVE_VOICE_MODE=offline``): typed input, no network.

It exists so the whole live flow (tool calls, read-backs, the confirmation gate, the browser's
confirmation card, the audit log) can be built, tested and demonstrated without a paid Gemini
session. It understands a few fixed phrasings, calls the same tools Gemini would, and writes
its replies from the tool results only:

- stock:     "stock of copper wire 2.5", "how many LED bulbs do we have", "check PRD-002"
- updates:   "received 20 coils of 2.5 copper wire, supplier delivery" (also issued, counted)
- workflows: "reorder 100 coils of 4 sq mm wire", "report MCB 32 A out of stock"
- documents: any other question ("What is the return window?")
- handoff:   "I want to talk to a person because the customer wants a refund"
- dispatches: "status of DSP-1045", "show delayed dispatches", "dispatches for Bhosale",
             "mark DSP-1045 as in transit", "cancel DSP-1044 because the customer asked"
- tickets:   "show open tickets", "raise a ticket for Bhosale: wrong cable length"
- escalations: "show open escalations", "show escalation ESC-0031",
             "resolve ESC-0031 because the wire arrived", "acknowledge ESC-0033"
- replies:   "yes" / "no" (or haan, nahi, ho, nako...) after a read-back

It is not a language model and makes no attempt to be one: anything else gets a short help text.
"""

import asyncio
import re
from collections.abc import AsyncIterator
from itertools import count
from typing import cast

from app.schemas.inventory import StockUnit
from app.services.action_rules import quantity_text
from app.services.assistant_tools import (
    CANCEL_PENDING_ACTION_TOOL,
    CONFIRM_PENDING_ACTION_TOOL,
)
from app.services.confirmation import classify_confirmation
from app.services.field_updates import PROPOSE_STOCK_UPDATE_TOOL
from app.services.handoff import PROPOSE_HANDOFF_TOOL
from app.services.inventory import CHECK_PRODUCT_STOCK_TOOL
from app.services.knowledge import SEARCH_COMPANY_DOCUMENTS_TOOL
from app.services.live.model import (
    AssistantTranscript,
    InputKind,
    ModelEvent,
    ModelUnavailable,
    ToolCallRequest,
    ToolCallResult,
    ToolCalls,
    TurnComplete,
)
from app.services.operations_tools import (
    FIND_DISPATCHES_TOOL,
    FIND_ESCALATIONS_TOOL,
    FIND_TICKETS_TOOL,
    PROPOSE_DISPATCH_UPDATE_TOOL,
    PROPOSE_ESCALATION_DECISION_TOOL,
    PROPOSE_TICKET_TOOL,
)
from app.services.workflows import PROPOSE_WORKFLOW_TOOL

HELP_TEXT = (
    'Offline mode understands a few phrasings. Try: "stock of copper wire 2.5", '
    '"received 20 coils of 2.5 copper wire, supplier delivery", '
    '"reorder 100 coils of 4 sq mm wire", "report MCB 32 A out of stock", '
    '"status of DSP-1045", "mark DSP-1045 as in transit", "raise a ticket for Bhosale: wrong '
    'cable length", "show open escalations", "resolve ESC-0031 because the wire arrived", '
    '"I want to talk to a person", or a policy question such as "What is the return window?"'
)

_DISPATCH_REF = r"(?:dispatch\s+)?(?P<ref>(?:dsp|so)[\s-]?\d+|\d{3,})"
_DISPATCH_STATUS = re.compile(
    rf"^(?:please\s+)?(?:mark|set|move|update)\s+{_DISPATCH_REF}\s+(?:as\s+|to\s+)?"
    r"(?P<status>packed|in[\s-]transit|delivered|cancelled|canceled)"
    r"(?:\s*(?:,|because|as|reason:?)\s*(?P<reason>.+))?$",
    re.I,
)
_DISPATCH_CANCEL = re.compile(
    rf"^(?:please\s+)?cancel\s+{_DISPATCH_REF}(?:\s*(?:,|because|as|reason:?)\s*(?P<reason>.+))?$",
    re.I,
)
_DISPATCH_FIND = (
    re.compile(
        rf"^(?:what(?:'s| is)\s+the\s+)?(?:status\s+of|where\s+is|show|check|find)\s+"
        rf"{_DISPATCH_REF}$",
        re.I,
    ),
    re.compile(
        r"^(?:show|list|find)\s+(?:me\s+)?(?:the\s+|all\s+)?(?P<status>delayed|active|scheduled|"
        r"packed|in[\s-]transit|delivered|cancelled)?\s*(?:dispatches|deliveries)$",
        re.I,
    ),
    re.compile(r"^(?:dispatches|deliveries)\s+(?:for|of)\s+(?P<customer>.+)$", re.I),
)
_TICKET_CREATE = re.compile(
    r"^(?:please\s+)?(?:raise|create|open|log)\s+(?:a\s+)?(?:(?P<priority>low|medium|high|urgent)"
    r"\s+(?:priority\s+)?)?(?:support\s+)?(?:ticket|complaint)\s+for\s+(?P<customer>.+?)"
    r"\s*(?::|-|\babout\b|\bsaying\b)\s*(?P<subject>.+)$",
    re.I,
)
_TICKET_FIND = (
    re.compile(
        r"^(?:show|list|find)\s+(?:me\s+)?(?:the\s+|all\s+)?(?P<status>open\s+)?tickets$", re.I
    ),
    re.compile(r"^tickets\s+(?:for|of)\s+(?P<customer>.+)$", re.I),
    re.compile(r"^(?:show|check|find|status\s+of)\s+(?:ticket\s+)?(?P<ticket>tkt[\s-]?\d+)$", re.I),
)
_ESCALATION_REF = r"(?:escalation\s+)?(?P<ref>esc[\s-]?\d+|\d{1,4})"
_ESCALATION_DECIDE = re.compile(
    rf"^(?:please\s+)?(?P<decision>acknowledge|resolve|solve|dismiss)\s+{_ESCALATION_REF}"
    r"(?:\s*(?:,|because|as|note:?|with\s+note:?)\s*(?P<note>.+))?$",
    re.I,
)
_ESCALATION_FIND = (
    re.compile(
        r"^(?:show|list|find)\s+(?:me\s+)?(?:the\s+|all\s+)?(?P<status>open|pending|acknowledged|"
        r"resolved|dismissed)?\s*escalations$",
        re.I,
    ),
    re.compile(rf"^(?:show|check|find|investigate)\s+{_ESCALATION_REF}$", re.I),
)

_UNIT = r"(?:coils?|boxes|box|pieces|piece|pcs|packs?|units?|nos)"
_QTY = r"(?P<qty>\d[\d,]*)"

_UPDATE = re.compile(
    rf"^(?:please\s+)?(?:record\s+|log\s+)?(?:stock\s+)?"
    rf"(?P<verb>received|receive|got|issued|issue|sold|dispatched|counted|count)\s+"
    rf"{_QTY}\s+(?P<rest>.+)$",
    re.I,
)
_REASON_SPLIT = re.compile(r"\s*(?:,|\s-\s|\bfor\b|\bbecause\b|\bdue to\b|\breason\b:?)\s*", re.I)
_REORDER = re.compile(
    rf"^(?:please\s+)?(?:raise\s+(?:a\s+)?)?(?:reorder|re-order)(?:\s+request)?(?:\s+for)?\s+"
    rf"{_QTY}\s+(?P<product>.+?)$",
    re.I,
)
_REPORT = re.compile(
    r"^(?:please\s+)?report\s+(?P<product>.+?)\s+(?:as\s+)?out[\s-]of[\s-]stock$", re.I
)
_STOCK = (
    re.compile(
        r"^(?:what(?:'s| is)\s+the\s+)?(?:check\s+)?(?:stock|inventory)(?:\s+level)?\s+"
        r"(?:of|for)\s+(?P<product>.+)$",
        re.I,
    ),
    re.compile(
        r"^how\s+(?:many|much)\s+(?P<product>.+?)\s+"
        r"(?:do\s+we\s+have|are\s+there|are\s+left|in\s+stock|left)$",
        re.I,
    ),
    re.compile(r"^check\s+(?P<product>.+?)(?:\s+stock)?$", re.I),
    re.compile(r"^(?P<product>.+?)\s+stock$", re.I),
)
_HANDOFF = re.compile(
    r"\b(?:talk|speak)\s+(?:to|with)\s+(?:a\s+|the\s+|your\s+)?"
    r"(?:person|human|supervisor|manager|someone|somebody)\b"
    r"|\bhand\s*(?:it\s+|this\s+)?(?:off|over)\b|\bhuman\s+handoff\b|\binsaan\b",
    re.I,
)
_HANDOFF_REASON = re.compile(r"\b(?:because|as|since|kyunki)\b\s*(?P<reason>.+)$", re.I)
_QUESTION_START = re.compile(
    r"^(?:what|how|when|who|whom|which|why|where|can|could|should|shall|is|are|do|does|may|must)\b",
    re.I,
)

_VERBS = {
    "received": "received",
    "receive": "received",
    "got": "received",
    "issued": "issued",
    "issue": "issued",
    "sold": "issued",
    "dispatched": "issued",
    "counted": "correction",
    "count": "correction",
}


def _clean_product(text: str) -> str:
    """The product words alone: no leading unit or "of", and plurals made singular.

    Dropping a plural "s" can only widen the match ("bulbs" -> "bulb" still finds "LED bulb"),
    because product search matches parts of words.
    """
    text = re.sub(rf"^(?:{_UNIT}\s+)?(?:of\s+)?", "", text.strip(), flags=re.I)
    words = [
        w[:-1] if len(w) > 3 and w.lower().endswith("s") and not w.lower().endswith("ss") else w
        for w in text.strip(" .?!").split()
    ]
    return " ".join(words)


def _quantity(text: str) -> int:
    return int(text.replace(",", ""))


def _words(items: list[str]) -> str:
    return items[0] if len(items) == 1 else ", ".join(items[:-1]) + " or " + items[-1]


class OfflineModelSession:
    def __init__(self) -> None:
        self._events: asyncio.Queue[ModelEvent] = asyncio.Queue()
        self._ids = count(1)
        self._pending_action_id: str | None = None

    @property
    def accepts(self) -> frozenset[InputKind]:
        return frozenset({"text"})

    async def send_text(self, text: str) -> None:
        call = self._decide(" ".join(text.split()))
        if call is None:
            await self._say(HELP_TEXT)
        else:
            await self._events.put(ToolCalls((call,)))

    async def start_audio(self) -> None:
        raise ModelUnavailable("Offline mode takes typed messages only.")

    async def send_audio(self, pcm16: bytes) -> None:
        raise ModelUnavailable("Offline mode takes typed messages only.")

    async def end_audio(self) -> None:
        raise ModelUnavailable("Offline mode takes typed messages only.")

    async def send_tool_results(self, results: list[ToolCallResult]) -> None:
        await self._say(" ".join(self._reply(r.name, r.result) for r in results))

    async def send_notice(self, text: str) -> None:
        # Notices report that the pending action was resolved outside the conversation.
        self._pending_action_id = None

    async def events(self) -> AsyncIterator[ModelEvent]:
        while True:
            yield await self._events.get()

    # --- Understanding the message ---

    def _call(self, name: str, **arguments: object) -> ToolCallRequest:
        return ToolCallRequest(call_id=f"offline-{next(self._ids)}", name=name, arguments=arguments)

    def _decide(self, text: str) -> ToolCallRequest | None:
        pending = self._pending_action_id
        if pending and classify_confirmation(text) != "unclear":
            return self._call(CONFIRM_PENDING_ACTION_TOOL, action_id=pending)

        request = self._request(text)
        if request is not None:
            return request
        if pending and "?" not in text and len(text.split()) <= 8:
            # Probably a reply to the read-back; the backend decides whether it is a yes.
            return self._call(CONFIRM_PENDING_ACTION_TOOL, action_id=pending)
        if text.endswith("?") or _QUESTION_START.match(text):
            return self._call(SEARCH_COMPANY_DOCUMENTS_TOOL, question=text)
        return None

    def _operations_request(self, bare: str) -> ToolCallRequest | None:
        if match := _DISPATCH_STATUS.match(bare):
            status = match["status"].lower().replace(" ", "-").replace("canceled", "cancelled")
            return self._call(
                PROPOSE_DISPATCH_UPDATE_TOOL,
                dispatch=match["ref"],
                new_status=status,
                reason=(match["reason"] or "").strip(),
            )
        if match := _DISPATCH_CANCEL.match(bare):
            return self._call(
                PROPOSE_DISPATCH_UPDATE_TOOL,
                dispatch=match["ref"],
                new_status="cancelled",
                reason=(match["reason"] or "").strip(),
            )
        if match := _TICKET_CREATE.match(bare):
            return self._call(
                PROPOSE_TICKET_TOOL,
                customer=match["customer"],
                subject=match["subject"],
                priority=(match["priority"] or "medium").lower(),
            )
        if match := _ESCALATION_DECIDE.match(bare):
            return self._call(
                PROPOSE_ESCALATION_DECISION_TOOL,
                escalation=match["ref"],
                decision=match["decision"].lower(),
                note=(match["note"] or "").strip(),
            )
        for pattern in _ESCALATION_FIND:
            if match := pattern.match(bare):
                groups = match.groupdict()
                if groups.get("ref"):
                    return self._call(FIND_ESCALATIONS_TOOL, escalation=groups["ref"])
                return self._call(
                    FIND_ESCALATIONS_TOOL, status=(groups.get("status") or "open").lower()
                )
        for pattern in _TICKET_FIND:
            if match := pattern.match(bare):
                groups = match.groupdict()
                if groups.get("ticket"):
                    return self._call(FIND_TICKETS_TOOL, ticket=groups["ticket"])
                if groups.get("customer"):
                    return self._call(FIND_TICKETS_TOOL, customer=groups["customer"])
                return self._call(FIND_TICKETS_TOOL, status="open")
        for pattern in _DISPATCH_FIND:
            if match := pattern.match(bare):
                groups = match.groupdict()
                if groups.get("ref"):
                    return self._call(FIND_DISPATCHES_TOOL, dispatch=groups["ref"])
                if groups.get("customer"):
                    return self._call(FIND_DISPATCHES_TOOL, customer=groups["customer"])
                status = (groups.get("status") or "active").lower().replace(" ", "-")
                return self._call(FIND_DISPATCHES_TOOL, status=status)
        return None

    def _request(self, text: str) -> ToolCallRequest | None:
        bare = text.rstrip(" .?!")
        if operation := self._operations_request(bare):
            return operation
        if _HANDOFF.search(bare):
            because = _HANDOFF_REASON.search(bare)
            return self._call(
                PROPOSE_HANDOFF_TOOL,
                reason=because["reason"] if because else "The user asked to talk to a person",
            )
        if match := _UPDATE.match(bare):
            parts = _REASON_SPLIT.split(match["rest"], maxsplit=1)
            product = parts[0]
            reason = parts[1] if len(parts) > 1 else ""
            return self._call(
                PROPOSE_STOCK_UPDATE_TOOL,
                product=_clean_product(product),
                adjustment=_VERBS[match["verb"].lower()],
                quantity=_quantity(match["qty"]),
                reason=reason.strip(),
            )
        if match := _REORDER.match(bare):
            return self._call(
                PROPOSE_WORKFLOW_TOOL,
                workflow="reorder_request",
                product=_clean_product(match["product"]),
                quantity=_quantity(match["qty"]),
            )
        if match := _REPORT.match(bare):
            return self._call(
                PROPOSE_WORKFLOW_TOOL,
                workflow="report_out_of_stock",
                product=_clean_product(match["product"]),
            )
        for pattern in _STOCK:
            if match := pattern.match(bare):
                return self._call(CHECK_PRODUCT_STOCK_TOOL, query=_clean_product(match["product"]))
        return None

    # --- Replying from tool results only ---

    def _reply(self, tool: str, result: dict[str, object]) -> str:
        outcome = result.get("outcome")
        if outcome == "needs_confirmation":
            self._pending_action_id = str(result["action_id"])
            return f"{result['readback']} Shall I go ahead? Please say yes or no."
        if tool in (CONFIRM_PENDING_ACTION_TOOL, CANCEL_PENDING_ACTION_TOOL):
            return self._action_reply(result)
        if tool == CHECK_PRODUCT_STOCK_TOOL:
            return self._stock_reply(result)
        if tool == SEARCH_COMPANY_DOCUMENTS_TOOL:
            return self._document_reply(result)
        if tool in (FIND_DISPATCHES_TOOL, FIND_TICKETS_TOOL, FIND_ESCALATIONS_TOOL):
            return self._lookup_reply(result)
        if outcome in ("ambiguous_customer", "no_customers"):
            return self._lookup_reply(result)
        return self._problem_reply(result)

    def _lookup_reply(self, result: dict[str, object]) -> str:
        outcome = result.get("outcome")
        if outcome == "ambiguous_customer":
            customers = result.get("customers")
            names = [str(c["name"]) for c in customers] if isinstance(customers, list) else []
            return f"Which customer do you mean: {_words(names)}?" if names else "Which customer?"
        if outcome == "no_customers":
            return "No customers are saved yet. Add one on the Dispatches or Tickets page first."
        if outcome == "none":
            return f"There are none ({result.get('filter')})."
        if outcome == "not_found":
            return f'I could not find "{result.get("query")}".'
        if outcome != "found":
            return self._problem_reply(result)
        lines: list[str] = []
        for key in ("dispatches", "tickets", "escalations"):
            rows = result.get(key)
            if not isinstance(rows, list):
                continue
            for row in rows:
                if key == "dispatches":
                    late = ", delayed" if row["delayed"] else ""
                    lines.append(
                        f"{row['id']} ({row['customer']}, {row['city']}): {row['status']}{late}, "
                        f"delivery person {row['delivery_person']}."
                    )
                elif key == "tickets":
                    lines.append(
                        f"{row['id']} ({row['customer']}): {row['subject']}, {row['priority']} "
                        f"priority, {row['status']}."
                    )
                else:
                    decide = ", ".join(row["can_decide"]) or "no further decision"
                    lines.append(
                        f"{row['id']} ({row['priority']}, {row['status']}) about {row['about']}: "
                        f"{row['reason']} Supervisor {row['supervisor']}. Can: {decide}."
                    )
        return f"{result.get('total')} found. " + " ".join(lines)

    def _action_reply(self, result: dict[str, object]) -> str:
        outcome = result.get("outcome")
        if outcome != "not_confirmed":
            self._pending_action_id = None
        if outcome == "executed":
            effects = result.get("effects")
            notes = " ".join(str(e) for e in effects) if isinstance(effects, list) else ""
            return f"Done. {result['summary']}. {notes}".strip()
        if outcome == "not_confirmed":
            return f"I need a clear yes or no. {result['readback']} Shall I go ahead?"
        if outcome == "cancelled":
            return "Okay, cancelled. Nothing was changed."
        if outcome == "expired":
            return "That request expired before it was confirmed, so nothing was changed."
        if outcome == "no_pending_action":
            return "There is nothing waiting for confirmation."
        return self._problem_reply(result)

    def _stock_reply(self, result: dict[str, object]) -> str:
        outcome = result.get("outcome")
        if outcome == "found":
            p = result["product"]
            assert isinstance(p, dict)
            status = str(p["stock_status"]).replace("-", " ")
            unit = cast(StockUnit, p["unit"])
            return (
                f"{p['name']} ({p['sku']}): {quantity_text(int(p['available_qty']), unit)} "
                f"available, {status}. Reorder level is "
                f"{quantity_text(int(p['reorder_level']), unit)}."
            )
        if outcome == "ambiguous":
            matches = result.get("matches")
            names = (
                [f"{m['name']} ({m['sku']})" for m in matches] if isinstance(matches, list) else []
            )
            return f"Which one do you mean: {_words(names)}?"
        if outcome == "not_found":
            return f'I could not find "{result.get("query")}" in the inventory.'
        return self._problem_reply(result)

    def _document_reply(self, result: dict[str, object]) -> str:
        if result.get("outcome") == "found":
            passages = result.get("passages")
            assert isinstance(passages, list) and passages
            best = passages[0]
            points = " ".join(str(point) for point in best["points"])
            source = best["link"] or f"uploaded file {best['file_name']}"
            return (
                f'According to "{best["article_title"]}" ({best["section_heading"]}): {points} '
                f"Source: {source}"
            )
        if result.get("outcome") == "not_found":
            return "The company documents do not cover that, so I can't answer it from them."
        return self._problem_reply(result)

    def _problem_reply(self, result: dict[str, object]) -> str:
        outcome = result.get("outcome")
        if outcome == "rejected" or outcome == "failed":
            reasons = result.get("reasons")
            text = " ".join(str(r) for r in reasons) if isinstance(reasons, list) else ""
            return f"I can't do that: {text}"
        if outcome == "ambiguous":
            return self._stock_reply(result)
        if outcome == "not_found":
            return f'I could not find "{result.get("query")}" in the inventory.'
        if outcome in ("ambiguous_customer", "no_customers"):
            return self._lookup_reply(result)
        if outcome == "unsupported_workflow":
            return "I can only raise a reorder request or report an out-of-stock product."
        if outcome == "invalid_input":
            return "Some details were missing or not valid. " + HELP_TEXT
        return "Sorry, that could not be done right now. Nothing was changed."

    async def _say(self, text: str) -> None:
        await self._events.put(AssistantTranscript(text))
        await self._events.put(TurnComplete())
