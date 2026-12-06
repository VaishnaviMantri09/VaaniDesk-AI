"""Voice operations: inventory adjustments, dispatches, support tickets and escalations.

The end-to-end cases replay real ``google.genai`` server messages (no network, nothing billed)
through the real Gemini adapter, ``LiveConversation`` and toolbox: the model asks for a propose
tool, the user answers the read-back in English, Hindi or Marathi, the model calls
``confirm_pending_action``, and the backend's confirmation gate decides. Then the store is
checked. The other tests cover the tools' own rules and the copy of the frontend sample data.
"""

import asyncio
import json
import re
from collections.abc import Callable
from itertools import count
from pathlib import Path
from typing import Any

import pytest

from app.schemas.live import LiveLanguage
from app.schemas.operations import DispatchChangeRequest
from app.services.assistant_tools import AssistantToolbox
from app.services.demo_store import DemoStore
from app.services.live.conversation import LiveConversation
from app.services.live.gemini import GeminiModelSession
from app.services.live.offline import OfflineModelSession
from app.services.operations import save_dispatch_change
from app.services.operations_data import (
    SAMPLE_DISPATCHES,
    SAMPLE_ESCALATIONS,
    SAMPLE_TICKETS,
)
from app.services.operations_tools import ascii_digits, resolve_customer
from scripts.simulate_gemini_tool_turn import (
    SILENCE_FRAME,
    ScriptedLiveSession,
    Turn,
    _RecordingBrowser,
    heard,
    reply,
    tool_call,
)

ACTION_ID = "ACT-TEST0001"

YES: dict[LiveLanguage, str] = {"en-IN": "Yes, go ahead.", "hi-IN": "हाँ, कर दो।", "mr-IN": "हो."}
NO: dict[LiveLanguage, str] = {"en-IN": "No, don't.", "hi-IN": "नहीं।", "mr-IN": "नको."}

# What a user might say in each language, and the English arguments the model sends.
OPERATIONS: dict[str, dict[str, Any]] = {
    "inventory": {
        "said": {
            "en-IN": "We received 25 exhaust fans from the supplier.",
            "hi-IN": "पच्चीस exhaust fan आए हैं, supplier से।",
            "mr-IN": "पंचवीस एक्झॉस्ट फॅन आले, सप्लायरकडून.",
        },
        "tool": "propose_stock_update",
        "args": {
            "product": "exhaust fan",
            "adjustment": "received",
            "quantity": 25,
            "reason": "supplier delivery",
        },
        "record": "ADJ-0001",
    },
    "dispatch": {
        "said": {
            "en-IN": "Mark dispatch 1045 as in transit.",
            "hi-IN": "डिस्पैच 1045 को in transit कर दो।",
            "mr-IN": "डिस्पॅच १०४५ इन ट्रान्झिट करा.",
        },
        "tool": "propose_dispatch_update",
        "args": {"dispatch": "DSP-1045", "new_status": "in-transit"},
        "record": "DSC-0001",
    },
    "ticket": {
        "said": {
            "en-IN": "Raise a ticket for Bhosale: the cable coils are 90 metres, not 100.",
            "hi-IN": "भोसले के लिए शिकायत दर्ज करो: केबल कॉइल 90 मीटर के हैं।",
            "mr-IN": "भोसले साठी तक्रार नोंदवा: केबल कॉइल 90 मीटरच आहेत.",
        },
        "tool": "propose_ticket",
        "args": {
            "customer": "Bhosle Electricals",
            "subject": "Wrong cable length",
            "description": "Cable coils are 90 m instead of 100 m.",
            "category": "product-quality",
            "priority": "high",
            "dispatch": "DSP-1043",
        },
        "record": "TKT-5001",
    },
    "escalation": {
        "said": {
            "en-IN": "Resolve escalation 31, the copper wire has arrived.",
            "hi-IN": "एस्केलेशन 31 सुलझाओ, कॉपर वायर आ गया है।",
            "mr-IN": "एस्केलेशन ३१ सोडवा, कॉपर वायर आली आहे.",
        },
        "tool": "propose_escalation_decision",
        "args": {
            "escalation": "ESC-0031",
            "decision": "resolve",
            "note": "Copper wire arrived; dispatch DSP-1043 will go out today.",
        },
        "record": "ESD-0001",
    },
}


def _ids() -> Callable[[], str]:
    numbers = count(1)
    return lambda: f"ACT-TEST{next(numbers):04d}"


def _run_session(
    tmp_path: Path, language: LiveLanguage, turns: list[Turn], replies: list[Turn]
) -> tuple[DemoStore, ScriptedLiveSession, _RecordingBrowser]:
    store = DemoStore(tmp_path / "store.json")
    toolbox = AssistantToolbox(
        store, "SIM-OPS", mode="simulated", language=language, new_action_id=_ids()
    )
    fake = ScriptedLiveSession(turns, replies)
    browser = _RecordingBrowser()

    async def count_of(kind: str, n: int) -> None:
        async with asyncio.timeout(5):
            while sum(m["type"] == kind for m in browser.json) < n:
                browser._arrived.clear()
                await browser._arrived.wait()

    async def main() -> str:
        conversation = LiveConversation(
            model=GeminiModelSession(fake),
            toolbox=toolbox,
            browser=browser,
            mode="gemini",
            max_session_seconds=20,
            language=language,
        )
        task = asyncio.create_task(conversation.run(browser.receive))
        await browser.until("ready")
        for n in range(1, len(turns) + 1):
            browser.send({"type": "audio_start"})
            browser.send(SILENCE_FRAME)
            browser.send({"type": "audio_end"})
            await count_of("turn_complete", n)
        browser.send({"type": "end"})
        return await asyncio.wait_for(task, timeout=5)

    assert asyncio.run(main()) == "client_ended"
    return store, fake, browser


def _propose_then_answer(
    tmp_path: Path, language: LiveLanguage, operation: str, answer: str
) -> tuple[DemoStore, list[dict[str, Any]]]:
    op = OPERATIONS[operation]
    turns = [
        [heard(op["said"][language]), *tool_call(op["tool"], op["args"], "call-1")],
        [
            heard(answer),
            *tool_call("confirm_pending_action", {"action_id": ACTION_ID}, "call-2"),
        ],
    ]
    replies = [reply("<read-back in the session language>"), reply("<result>")]
    store, fake, _ = _run_session(tmp_path, language, turns, replies)
    results = [dict(r.response or {}) for r in fake.tool_responses()]
    return store, results


@pytest.mark.parametrize("language", ["en-IN", "hi-IN", "mr-IN"])
@pytest.mark.parametrize("operation", list(OPERATIONS))
def test_each_operation_runs_by_voice_in_each_language(
    operation: str, language: LiveLanguage, tmp_path: Path
) -> None:
    store, results = _propose_then_answer(tmp_path, language, operation, YES[language])

    proposed, confirmed = results
    assert proposed["outcome"] == "needs_confirmation", proposed
    assert proposed["action_id"] == ACTION_ID
    assert confirmed["outcome"] == "executed", confirmed
    assert confirmed["record_id"] == OPERATIONS[operation]["record"]
    assert confirmed["confirmed_via"] == "voice"

    state = store.snapshot()
    if operation == "inventory":
        [adjustment] = state.stock_adjustments
        assert (adjustment.product_id, adjustment.resulting_qty - adjustment.previous_qty) == (
            "PRD-014",
            25,
        )
    elif operation == "dispatch":
        [change] = state.dispatch_changes
        assert (change.dispatch_id, change.previous_status, change.new_status, change.source) == (
            "DSP-1045",
            "packed",
            "in-transit",
            "assistant",
        )
    elif operation == "ticket":
        [ticket] = state.tickets
        assert (ticket.customer_id, ticket.dispatch_id, ticket.priority) == (
            "CUS-002",
            "DSP-1043",
            "high",
        )
        assert (ticket.channel, ticket.language, ticket.source) == (
            "voice-assistant",
            language,
            "assistant",
        )
    else:
        [decision] = state.escalation_decisions
        assert (decision.escalation_id, decision.previous_status, decision.new_status) == (
            "ESC-0031",
            "pending",
            "resolved",
        )
        # The owner decides an escalation assigned to the operations manager on their behalf.
        assert (decision.decided_by, decision.on_behalf_of) == ("TM-01", "TM-02")
    executed = [a for a in state.audit if a.event == "action_executed"]
    assert [a.record_id for a in executed] == [OPERATIONS[operation]["record"]]


@pytest.mark.parametrize("language", ["en-IN", "hi-IN", "mr-IN"])
@pytest.mark.parametrize("operation", list(OPERATIONS))
def test_a_no_in_each_language_cancels_and_writes_nothing(
    operation: str, language: LiveLanguage, tmp_path: Path
) -> None:
    store, results = _propose_then_answer(tmp_path, language, operation, NO[language])

    assert [r["outcome"] for r in results] == ["needs_confirmation", "cancelled"]
    state = store.snapshot()
    assert (
        not (state.stock_adjustments or state.dispatch_changes or state.tickets)
        and not state.escalation_decisions
    )


def test_lookups_run_by_voice_and_see_saved_changes(tmp_path: Path) -> None:
    turns = [
        [heard("Show open escalations"), *tool_call("find_escalations", {}, "call-1")],
        [heard("Where is 1045?"), *tool_call("find_dispatches", {"dispatch": "१०४५"}, "call-2")],
        [heard("Bhosale tickets"), *tool_call("find_tickets", {"customer": "Bhosale"}, "call-3")],
    ]
    replies = [reply("..."), reply("..."), reply("...")]
    _, fake, browser = _run_session(tmp_path, "mr-IN", turns, replies)

    escalations, dispatches, tickets = [dict(r.response or {}) for r in fake.tool_responses()]
    assert [e["id"] for e in escalations["escalations"]] == ["ESC-0031", "ESC-0032", "ESC-0033"]
    assert (
        escalations["escalations"][0]["about"] == "dispatch DSP-1043 for Bhosale Electrical Works"
    )
    assert escalations["escalations"][0]["can_decide"] == ["acknowledge", "resolve", "dismiss"]
    [dsp] = dispatches["dispatches"]
    assert (dsp["id"], dsp["status"], dsp["delivery_person"]) == (
        "DSP-1045",
        "packed",
        "Ganesh Pawar",
    )
    assert [t["id"] for t in tickets["tickets"]] == ["TKT-2041"]
    assert [m["name"] for m in browser.json if m["type"] == "tool"] == [
        "find_escalations",
        "find_dispatches",
        "find_tickets",
    ]


# --- The tools' own rules (through the toolbox, as the model calls them) ---


@pytest.fixture
def toolbox(tmp_path: Path) -> AssistantToolbox:
    return AssistantToolbox(
        DemoStore(tmp_path / "store.json"), "SIM-RULES", language="hi-IN", new_action_id=_ids()
    )


def _say(toolbox: AssistantToolbox, words: str) -> None:
    toolbox.begin_user_turn(spoken=True)
    toolbox.add_user_transcript(words)


def test_cancelling_a_dispatch_needs_a_reason(toolbox: AssistantToolbox) -> None:
    result = toolbox.call_tool(
        "propose_dispatch_update", {"dispatch": "DSP-1044", "new_status": "cancelled"}
    )
    assert result["outcome"] == "rejected"
    assert "Enter a reason for cancelling this dispatch." in result["reasons"]  # type: ignore[operator]
    ok = toolbox.call_tool(
        "propose_dispatch_update",
        {"dispatch": "SO-0424", "new_status": "cancel", "reason": "Customer asked"},
    )
    assert ok["outcome"] == "needs_confirmation"
    assert "DSP-1044" in str(ok["readback"])


def test_an_impossible_dispatch_move_is_explained(toolbox: AssistantToolbox) -> None:
    result = toolbox.call_tool(
        "propose_dispatch_update", {"dispatch": "DSP-1036", "new_status": "packed"}
    )
    assert result == {
        "outcome": "rejected",
        "reasons": ["A delivered dispatch cannot be marked packed."],
    }
    assert (
        toolbox.call_tool("propose_dispatch_update", {"dispatch": "DSP-9", "new_status": "packed"})[
            "outcome"
        ]
        == "not_found"
    )


def test_a_dispatch_changed_on_the_web_before_the_yes_fails_cleanly(
    toolbox: AssistantToolbox, tmp_path: Path
) -> None:
    proposed = toolbox.call_tool(
        "propose_dispatch_update", {"dispatch": "DSP-1045", "new_status": "in-transit"}
    )
    save_dispatch_change(
        DemoStore(tmp_path / "store.json"),
        DispatchChangeRequest(
            dispatch_id="DSP-1045", previous_status="packed", new_status="in-transit"
        ),
        webhook_configured=False,
    )
    _say(toolbox, "हाँ")
    result = toolbox.call_tool("confirm_pending_action", {"action_id": proposed["action_id"]})
    assert result["outcome"] == "failed"
    assert len(DemoStore(tmp_path / "store.json").snapshot().dispatch_changes) == 1


def test_resolving_needs_a_note_and_a_decided_escalation_is_final(
    toolbox: AssistantToolbox,
) -> None:
    missing = toolbox.call_tool(
        "propose_escalation_decision", {"escalation": "31", "decision": "resolve"}
    )
    assert missing == {
        "outcome": "rejected",
        "reasons": ["Enter a resolution note: what was decided."],
    }
    final = toolbox.call_tool(
        "propose_escalation_decision", {"escalation": "ESC-0029", "decision": "acknowledge"}
    )
    assert final["outcome"] == "rejected"

    acknowledged = toolbox.call_tool(
        "propose_escalation_decision", {"escalation": "esc 33", "decision": "acknowledge"}
    )
    assert acknowledged["outcome"] == "needs_confirmation"
    # Assigned to the owner herself: no "on behalf of".
    assert str(acknowledged["readback"]).endswith("Decided by Priya Sharma (owner).")
    _say(toolbox, "हाँ जी")
    assert (
        toolbox.call_tool("confirm_pending_action", {"action_id": acknowledged["action_id"]})[
            "outcome"
        ]
        == "executed"
    )
    again = toolbox.call_tool("find_escalations", {"escalation": "ESC-0033"})["escalations"]
    assert again[0]["status"] == "acknowledged"  # type: ignore[index]
    assert again[0]["can_decide"] == ["resolve", "dismiss"]  # type: ignore[index]


def test_a_ticket_for_an_unclear_customer_asks_which_one(toolbox: AssistantToolbox) -> None:
    result = toolbox.call_tool("propose_ticket", {"customer": "Pune", "subject": "Late"})
    assert result["outcome"] == "ambiguous_customer"
    unknown_dispatch = toolbox.call_tool(
        "propose_ticket", {"customer": "Mehta", "subject": "Late", "dispatch": "DSP-1043"}
    )
    assert unknown_dispatch == {
        "outcome": "rejected",
        "reasons": ["Dispatch DSP-1043 belongs to a different customer."],
    }
    ticket = toolbox.call_tool(
        "propose_ticket",
        {"customer": "Mehta Lighting", "subject": "Lights flicker", "priority": ""},
    )
    assert ticket["outcome"] == "needs_confirmation"
    assert str(ticket["readback"]).startswith(
        "Raise a medium priority general support ticket for Mehta Lighting House (CUS-006)."
    )


@pytest.mark.parametrize(
    ("spoken", "expected"),
    [
        ("Bhosale", "CUS-002"),
        ("bhosle electricals", "CUS-002"),
        ("Sachin Bhosale", "CUS-002"),
        ("CUS-006", "CUS-006"),
        ("Mehta Lighting", "CUS-006"),
        ("sai hardware", "CUS-003"),
        ("Shree Ganesh", "CUS-001"),
        ("vidya niketan school", "CUS-009"),
    ],
)
def test_customers_are_found_as_spoken(spoken: str, expected: str) -> None:
    assert resolve_customer(spoken).found == expected


def test_devanagari_digits_are_read() -> None:
    assert ascii_digits("डीएसपी-१०४५") == "डीएसपी-1045"


# --- Offline mode (typed English, free) ---


@pytest.mark.parametrize(
    ("typed", "tool", "arguments"),
    [
        ("status of DSP-1045", "find_dispatches", {"dispatch": "DSP-1045"}),
        ("show delayed dispatches", "find_dispatches", {"status": "delayed"}),
        (
            "mark DSP-1045 as in transit",
            "propose_dispatch_update",
            {"dispatch": "DSP-1045", "new_status": "in-transit", "reason": ""},
        ),
        (
            "cancel DSP-1044 because the customer asked",
            "propose_dispatch_update",
            {"dispatch": "DSP-1044", "new_status": "cancelled", "reason": "the customer asked"},
        ),
        ("show open tickets", "find_tickets", {"status": "open"}),
        (
            "raise a ticket for Bhosale: wrong cable length",
            "propose_ticket",
            {"customer": "Bhosale", "subject": "wrong cable length", "priority": "medium"},
        ),
        ("show open escalations", "find_escalations", {"status": "open"}),
        ("show escalation ESC-0031", "find_escalations", {"escalation": "ESC-0031"}),
        (
            "resolve ESC-0031 because the wire arrived",
            "propose_escalation_decision",
            {"escalation": "ESC-0031", "decision": "resolve", "note": "the wire arrived"},
        ),
        ("stock of copper wire 2.5", "check_product_stock", {"query": "copper wire 2.5"}),
    ],
)
def test_offline_mode_understands_the_new_phrases(
    typed: str, tool: str, arguments: dict[str, object]
) -> None:
    call = OfflineModelSession()._decide(typed)
    assert call is not None
    assert (call.name, call.arguments) == (tool, arguments)


# --- Parity with the frontend sample data ---

MOCK = Path(__file__).resolve().parents[2] / "frontend" / "src" / "lib" / "mock"


def _blocks(file: str, marker: str) -> list[str]:
    source = (MOCK / file).read_text(encoding="utf-8")
    return re.split(r"\n  \{\n", source.split(marker, 1)[1])[1:]


def _value(block: str, key: str) -> Any:
    match = re.search(rf"\b{key}: (\"(?:[^\"\\\\]|\\\\.)*\"|null)", block)
    if match is None:
        pytest.fail(f"{key} not found in a frontend record")
    return json.loads(match.group(1))


def test_sample_escalations_match_the_frontend() -> None:
    frontend = []
    for block in _blocks("escalations.ts", "export const escalations: Escalation[] = ["):
        source = re.search(r'source: \{ kind: "([^"]+)", id: "([^"]+)" \}', block)
        raiser = re.search(r'raisedBy: \{ kind: "(\w+)"(?:, id: "([^"]+)")? \}', block)
        assert source and raiser
        frontend.append(
            (
                _value(block, "id"),
                source.groups(),
                raiser.group(2),
                _value(block, "reason"),
                _value(block, "priority"),
                _value(block, "supervisorId"),
                _value(block, "status"),
                (_value(block, "createdAt"), _value(block, "updatedAt"), _value(block, "closedAt")),
                _value(block, "resolutionNote"),
            )
        )
    backend = [
        (
            e.id,
            (e.source_kind, e.source_id),
            e.raised_by,
            e.reason,
            e.priority,
            e.supervisor_id,
            e.status,
            (
                e.created_at.isoformat(),
                e.updated_at.isoformat(),
                e.closed_at.isoformat() if e.closed_at else None,
            ),
            e.resolution_note,
        )
        for e in SAMPLE_ESCALATIONS.values()
    ]
    assert frontend == backend


def test_sample_tickets_and_dispatch_details_match_the_frontend() -> None:
    tickets = [
        tuple(
            _value(b, k) for k in ("id", "customerId", "subject", "category", "priority", "status")
        )
        for b in _blocks("tickets.ts", "export const tickets: Ticket[] = [")
    ]
    assert tickets == [
        (t.id, t.customer_id, t.subject, t.category, t.priority, t.status)
        for t in SAMPLE_TICKETS.values()
    ]
    dispatches = [
        (_value(b, "id"), _value(b, "city"), _value(b, "expectedBy"))
        for b in _blocks("dispatches.ts", "export const dispatches: Dispatch[] = [")
    ]
    assert dispatches == [
        (d.id, d.city, d.expected_by.isoformat()) for d in SAMPLE_DISPATCHES.values()
    ]
