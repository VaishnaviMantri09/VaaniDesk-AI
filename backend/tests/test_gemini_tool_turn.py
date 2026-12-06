"""A Gemini tool-call turn end to end, with scripted server messages and no network.

The server messages are real ``google.genai`` types replayed in place of Gemini
(``scripts/simulate_gemini_tool_turn.py``); everything after that is the real code: ``translate``
and ``GeminiModelSession``, ``LiveConversation``, the toolbox, ``send_tool_response`` and the
reply that follows. Covers the inventory lookup, malformed arguments, an unknown tool, a tool
error, a turn with no tool call, a call in an unexpected shape and a turn with no transcription,
plus what is logged (names and counts, never words) and what the session record keeps.
"""

import logging
import re
from pathlib import Path

import pytest
from google.genai import types

from app.services.assistant_tools import AssistantToolbox
from app.services.demo_store import DemoStore
from app.services.live.gemini import translate
from app.services.live.model import ModelNote, ToolCallRequest, ToolCalls
from scripts.simulate_gemini_tool_turn import CASES, LABEL, RECORD_MODE, CaseReport, run_case

FRONTEND_PRODUCTS = Path(__file__).resolve().parents[2] / "frontend/src/lib/mock/products.ts"
CASE = {case.name: case for case in CASES}


def _run(name: str, tmp_path: Path) -> CaseReport:
    return run_case(CASE[name], tmp_path)


def _frontend_product(product_id: str) -> dict[str, str]:
    """The Inventory page's own record for ``product_id``, read from its source file."""
    for line in FRONTEND_PRODUCTS.read_text(encoding="utf-8").splitlines():
        if f'id: "{product_id}"' in line:
            pairs = re.findall(r'(\w+): (?:"([^"]*)"|(-?\d+))', line)
            return {key: text or number for key, text, number in pairs}
    pytest.fail(f"{product_id} not found in {FRONTEND_PRODUCTS}")


@pytest.mark.parametrize("name", [case.name for case in CASES])
def test_every_case_behaves_as_expected(name: str, tmp_path: Path) -> None:
    report = _run(name, tmp_path)
    assert report.problems() == []


def test_a_stock_call_runs_returns_its_result_and_the_reply_follows(tmp_path: Path) -> None:
    report = _run("stock_found", tmp_path)

    # The result went back to the model, matched to its call id.
    [response] = report.tool_responses
    assert (response.id, response.name) == ("call-1", "check_product_stock")
    assert response.response is not None
    product = response.response["product"]
    assert response.response["outcome"] == "found"

    # Same figures as the Inventory page's sample data.
    page = _frontend_product("PRD-013")
    assert product["id"] == "PRD-013"
    assert product["name"] == page["name"]
    assert product["available_qty"] == int(page["availableQty"]) == 84
    assert product["reorder_level"] == int(page["reorderLevel"])
    assert product["stock_status"] == "in-stock"

    # The page gets the user's words, the tool result and the reply as separate messages,
    # in that order.
    shown = [m for m in report.browser if m["type"] in ("transcript", "tool", "turn_complete")]
    assert [(m["type"], m.get("role")) for m in shown] == [
        ("transcript", "user"),
        ("tool", None),
        ("transcript", "assistant"),
        ("turn_complete", None),
    ]
    assert shown[1]["result"]["product"]["available_qty"] == 84

    # Audited, and kept in the in-memory session summary with a readable summary (no words).
    assert [a["event"] for a in report.audit] == ["tool_call", "session_ended"]
    assert report.audit[0]["summary"] == "check_product_stock -> found"
    [note] = report.record.tool_calls
    assert note.summary is not None and "PRD-013" in note.summary and "84 pcs" in note.summary
    assert report.record.metrics.user_transcript_chars > 0
    assert report.record.untranscribed_turns == []


def test_malformed_arguments_get_invalid_input_and_the_session_goes_on(tmp_path: Path) -> None:
    report = _run("malformed_arguments", tmp_path)
    [response] = report.tool_responses
    assert response.response is not None
    assert response.response["outcome"] == "invalid_input"
    assert any("query" in error for error in response.response["errors"])
    assert report.end_reason == "client_ended"


def test_an_unknown_tool_gets_an_error_result(tmp_path: Path) -> None:
    report = _run("unknown_tool", tmp_path)
    [response] = report.tool_responses
    assert response.response == {
        "outcome": "error",
        "message": "Unknown tool 'check_delivery_status'.",
    }
    assert report.audit[0]["summary"] == "check_delivery_status -> error"


def test_a_tool_error_is_answered_not_fatal(tmp_path: Path) -> None:
    report = _run("tool_error", tmp_path)
    [response] = report.tool_responses
    assert response.response is not None and response.response["outcome"] == "error"
    assert "Nothing was changed" in response.response["message"]
    assert report.record.tool_calls[0].summary == "the lookup failed"


def test_a_turn_without_a_tool_call_sends_nothing_back(tmp_path: Path) -> None:
    report = _run("no_tool_call", tmp_path)
    assert report.tool_responses == []
    assert [a["event"] for a in report.audit] == ["session_ended"]
    assert report.record.metrics.tool_calls == 0
    assert any("tools [none]" in line for line in report.log_lines)


def test_a_function_call_inside_the_content_is_noted_not_run(tmp_path: Path) -> None:
    report = _run("function_call_in_content", tmp_path)
    assert report.tool_responses == []
    assert report.record.metrics.model_notes == {"function_call_part:check_product_stock": 1}
    assert any(
        "notes [function_call_part:check_product_stock x1]" in line for line in report.log_lines
    )


def test_a_turn_with_no_transcription_is_marked_in_the_summary(tmp_path: Path) -> None:
    report = _run("no_user_transcript", tmp_path)
    assert not any(m["type"] == "transcript" and m["role"] == "user" for m in report.browser)
    assert report.record.untranscribed_turns == [1]
    assert any("heard 0 chars" in line for line in report.log_lines)


@pytest.mark.parametrize("name", [case.name for case in CASES])
def test_logs_carry_no_words(name: str, tmp_path: Path) -> None:
    report = _run(name, tmp_path)
    words = [m["text"] for m in report.browser if m["type"] == "transcript"]
    words += ["ceiling fans", "D-1"]  # tool arguments come from the user's words too
    for line in report.log_lines:
        for text in words:
            assert text not in line, f"{text!r} logged in {line!r}"


def test_simulated_sessions_are_never_recorded_as_gemini(tmp_path: Path) -> None:
    report = _run("stock_found", tmp_path)
    assert report.record.mode == RECORD_MODE != "gemini"
    assert "not Gemini" in LABEL


def test_an_unexpected_tool_exception_is_answered_and_audited(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    toolbox = AssistantToolbox(DemoStore(tmp_path / "store.json"), "S-1")

    def boom(arguments: object) -> object:
        raise ValueError("ceiling fans")  # a message that quotes the arguments

    monkeypatch.setitem(toolbox._handlers, "check_product_stock", boom)
    with caplog.at_level(logging.ERROR):
        result = toolbox.call_tool("check_product_stock", {"query": "ceiling fans"})

    assert result["outcome"] == "error"
    assert "do not say it worked" in str(result["message"])
    assert "raised ValueError" in caplog.text and "ceiling" not in caplog.text
    [entry] = DemoStore(tmp_path / "store.json").snapshot().audit
    assert entry.summary == "check_product_stock -> error"


# --- translate: shapes that are noted, not acted on ---


def _content(**kwargs: object) -> types.LiveServerMessage:
    return types.LiveServerMessage(server_content=types.LiveServerContent(**kwargs))


def test_interim_transcription_is_noted_not_shown() -> None:
    message = _content(interim_input_transcription=types.Transcription(text="how many"))
    assert translate(message) == [ModelNote("interim_transcription")]


def test_a_thought_part_is_noted() -> None:
    message = _content(
        model_turn=types.Content(role="model", parts=[types.Part(text="hmm", thought=True)])
    )
    assert translate(message) == [ModelNote("thought_part")]


def test_an_empty_tool_call_is_noted() -> None:
    message = types.LiveServerMessage(tool_call=types.LiveServerToolCall(function_calls=[]))
    assert translate(message) == [ModelNote("empty_tool_call")]


def test_a_streamed_function_call_is_noted_and_still_passed_on() -> None:
    call = types.FunctionCall(id="f1", name="check_product_stock", args={}, will_continue=True)
    message = types.LiveServerMessage(tool_call=types.LiveServerToolCall(function_calls=[call]))
    assert translate(message) == [
        ModelNote("partial_function_call", "check_product_stock"),
        ToolCalls((ToolCallRequest("f1", "check_product_stock", {}),)),
    ]


def test_a_cancellation_is_noted() -> None:
    message = types.LiveServerMessage(
        tool_call_cancellation=types.LiveServerToolCallCancellation(ids=["f1"])
    )
    assert translate(message) == [ModelNote("tool_call_cancelled")]


def test_a_tool_call_logs_names_only(caplog: pytest.LogCaptureFixture) -> None:
    call = types.FunctionCall(id="f1", name="check_product_stock", args={"query": "ceiling fans"})
    message = types.LiveServerMessage(tool_call=types.LiveServerToolCall(function_calls=[call]))
    with caplog.at_level(logging.INFO):
        translate(message)
    assert "Gemini asked for 1 tool call(s): check_product_stock" in caplog.text
    assert "ceiling" not in caplog.text
