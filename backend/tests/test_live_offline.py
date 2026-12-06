"""The offline stand-in: which tool it calls for a typed message, and how it replies."""

import asyncio

import pytest

from app.services.live.model import (
    AssistantTranscript,
    ModelEvent,
    ModelUnavailable,
    ToolCallRequest,
    ToolCallResult,
    ToolCalls,
    TurnComplete,
)
from app.services.live.offline import HELP_TEXT, OfflineModelSession


def _next_events(model: OfflineModelSession, n: int) -> list[ModelEvent]:
    async def take() -> list[ModelEvent]:
        stream = model.events()
        return [await anext(stream) for _ in range(n)]

    return asyncio.run(asyncio.wait_for(take(), timeout=2))


def _call_for(text: str, model: OfflineModelSession | None = None) -> ToolCallRequest:
    model = model or OfflineModelSession()
    asyncio.run(model.send_text(text))
    [event] = _next_events(model, 1)
    assert isinstance(event, ToolCalls), event
    [call] = event.calls
    return call


def _reply_to(model: OfflineModelSession, name: str, result: dict[str, object]) -> str:
    asyncio.run(model.send_tool_results([ToolCallResult("c1", name, result)]))
    reply, done = _next_events(model, 2)
    assert isinstance(reply, AssistantTranscript) and isinstance(done, TurnComplete)
    return reply.text


@pytest.mark.parametrize(
    ("text", "query"),
    [
        ("stock of copper wire 2.5", "copper wire 2.5"),
        ("What is the stock level of PRD-002?", "PRD-002"),
        ("how many LED bulbs do we have?", "LED bulb"),
        ("How many exhaust fans are left", "exhaust fan"),
        ("check WC-CU25-90", "WC-CU25-90"),
        ("RCCB stock", "RCCB"),
    ],
)
def test_stock_questions_call_check_product_stock(text: str, query: str) -> None:
    call = _call_for(text)

    assert (call.name, call.arguments) == ("check_product_stock", {"query": query})


@pytest.mark.parametrize(
    ("text", "arguments"),
    [
        (
            "received 20 coils of 2.5 copper wire, supplier delivery",
            {
                "product": "2.5 copper wire",
                "adjustment": "received",
                "quantity": 20,
                "reason": "supplier delivery",
            },
        ),
        (
            "issued 1,200 LED bulbs for site order at Pune",
            {
                "product": "LED bulb",
                "adjustment": "issued",
                "quantity": 1200,
                "reason": "site order at Pune",
            },
        ),
        (
            "counted 50 PRD-003 because monthly count",
            {
                "product": "PRD-003",
                "adjustment": "correction",
                "quantity": 50,
                "reason": "monthly count",
            },
        ),
        (
            "issued 5 PRD-003",  # no reason: the tool rejects it and the reply asks for one
            {"product": "PRD-003", "adjustment": "issued", "quantity": 5, "reason": ""},
        ),
    ],
)
def test_updates_call_propose_stock_update(text: str, arguments: dict[str, object]) -> None:
    call = _call_for(text)

    assert (call.name, call.arguments) == ("propose_stock_update", arguments)


def test_workflows_call_propose_workflow() -> None:
    reorder = _call_for("Please raise a reorder request for 100 coils of 4 sq mm wire")
    report = _call_for("report MCB 32 A out of stock")

    assert reorder.arguments == {
        "workflow": "reorder_request",
        "product": "4 sq mm wire",
        "quantity": 100,
    }
    assert report.arguments == {"workflow": "report_out_of_stock", "product": "MCB 32 A"}


def test_questions_search_the_documents() -> None:
    call = _call_for("What is the return window?")

    assert (call.name, call.arguments) == (
        "search_company_documents",
        {"question": "What is the return window?"},
    )


def test_anything_else_gets_help() -> None:
    model = OfflineModelSession()
    asyncio.run(model.send_text("sing me a song"))

    reply, done = _next_events(model, 2)
    assert reply == AssistantTranscript(HELP_TEXT)
    assert isinstance(done, TurnComplete)


def test_after_a_readback_replies_go_to_the_confirmation_gate() -> None:
    model = OfflineModelSession()
    _call_for("reorder 100 coils of 4 sq mm wire", model)
    reply = _reply_to(
        model,
        "propose_workflow",
        {"outcome": "needs_confirmation", "action_id": "ACT-1", "readback": "Raise a reorder."},
    )

    assert reply == "Raise a reorder. Shall I go ahead? Please say yes or no."
    for text in ("yes", "nahi", "hmm, okay"):  # the backend decides what each one means
        call = _call_for(text, model)
        assert (call.name, call.arguments) == ("confirm_pending_action", {"action_id": "ACT-1"})


def test_a_new_request_while_pending_is_handled_as_a_request() -> None:
    model = OfflineModelSession()
    _call_for("reorder 100 coils of 4 sq mm wire", model)
    _reply_to(
        model,
        "propose_workflow",
        {"outcome": "needs_confirmation", "action_id": "ACT-1", "readback": "R."},
    )

    assert _call_for("stock of PRD-002", model).name == "check_product_stock"
    assert _call_for("What is the return window?", model).name == "search_company_documents"


def test_a_resolution_clears_the_pending_action() -> None:
    model = OfflineModelSession()
    _call_for("reorder 100 coils of 4 sq mm wire", model)
    _reply_to(
        model,
        "propose_workflow",
        {"outcome": "needs_confirmation", "action_id": "ACT-1", "readback": "R."},
    )
    reply = _reply_to(
        model, "confirm_pending_action", {"outcome": "cancelled", "action_id": "ACT-1"}
    )

    assert reply == "Okay, cancelled. Nothing was changed."
    asyncio.run(model.send_text("yes"))
    assert _next_events(model, 1) == [AssistantTranscript(HELP_TEXT)]


def test_replies_come_from_tool_results() -> None:
    model = OfflineModelSession()
    found = _reply_to(
        model,
        "check_product_stock",
        {
            "outcome": "found",
            "product": {
                "name": "LED bulb 9 W",
                "sku": "LT-BLB-09",
                "unit": "pcs",
                "available_qty": 1450,
                "reorder_level": 500,
                "stock_status": "in-stock",
            },
        },
    )
    rejected = _reply_to(
        model, "propose_stock_update", {"outcome": "rejected", "reasons": ["A reason is needed."]}
    )
    not_covered = _reply_to(model, "search_company_documents", {"outcome": "not_found"})

    assert found == (
        "LED bulb 9 W (LT-BLB-09): 1,450 pieces available, in stock. Reorder level is 500 pieces."
    )
    assert rejected == "I can't do that: A reason is needed."
    assert not_covered.startswith("The company documents do not cover that")


def test_offline_mode_takes_no_audio() -> None:
    model = OfflineModelSession()

    assert model.accepts == frozenset({"text"})
    with pytest.raises(ModelUnavailable):
        asyncio.run(model.start_audio())
