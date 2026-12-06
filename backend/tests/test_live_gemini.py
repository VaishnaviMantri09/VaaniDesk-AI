"""The Gemini Live adapter, without a network: config, message translation, a fake session."""

import asyncio
import logging
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any

import pytest
from google.genai import errors, types

from app.core.config import Settings
from app.services.assistant_tools import TOOL_DECLARATIONS
from app.services.live.gemini import (
    NOTICE_PREFIX,
    TOOL_BEHAVIOR,
    GeminiModelSession,
    build_live_config,
    open_gemini_session,
    translate,
)
from app.services.live.model import (
    AssistantAudio,
    AssistantTranscript,
    Interrupted,
    ModelClosed,
    ModelEvent,
    ModelNote,
    ModelUnavailable,
    ToolCallRequest,
    ToolCallResult,
    ToolCalls,
    TurnComplete,
    UserTranscript,
)
from app.services.live.prompt import LANGUAGE_RULES, build_system_instruction
from scripts.gemini_text_probe import render_setup


def test_config_is_push_to_talk_audio_with_every_tool() -> None:
    config = build_live_config()

    assert config.response_modalities == [types.Modality.AUDIO]
    assert config.realtime_input_config is not None
    detection = config.realtime_input_config.automatic_activity_detection
    assert detection is not None and detection.disabled is True
    assert config.input_audio_transcription is not None
    assert config.output_audio_transcription is not None
    assert config.tools is not None
    [tool] = config.tools
    assert isinstance(tool, types.Tool) and tool.function_declarations is not None
    assert [f.name for f in tool.function_declarations] == [d.name for d in TOOL_DECLARATIONS]
    assert "confirm_pending_action" in str(config.system_instruction)


@pytest.mark.parametrize("language", ["mr-IN", "hi-IN", "en-IN"])
def test_the_chosen_language_is_in_the_system_instruction(language: Any) -> None:
    rules = LANGUAGE_RULES[language]
    instruction = str(build_live_config(language).system_instruction)

    assert instruction == build_system_instruction(language)
    assert f"Session language: {rules.name} ({rules.native})" in instruction
    assert f"Speak every reply in {rules.name}, from the first turn to the last" in instruction
    assert rules.go_ahead in instruction and rules.clarify in instruction
    assert "Do not guess, do not switch language" in instruction
    assert f"Reply to them in {rules.name}." in instruction  # app notices
    assert "Tool arguments are always in English" in instruction
    # No other language is named as the session language.
    others = [r.name for code, r in LANGUAGE_RULES.items() if code != language]
    assert not any(f"Session language: {name}" in instruction for name in others)


def test_marathi_and_hindi_never_switch_and_translate_the_read_back() -> None:
    for language in ("mr-IN", "hi-IN"):
        name = LANGUAGE_RULES[language].name
        instruction = build_system_instruction(language)
        assert "Never switch to English or any other language during the session" in instruction
        assert f"Read back every detail of the returned readback in {name}" in instruction
        assert "word for word" not in instruction
        assert f"Explain them in {name}; never read an English sentence out" in instruction
    assert '"सांग" / "सांगा" means "tell"' in build_system_instruction("mr-IN")
    english = build_system_instruction("en-IN")
    assert "Read the returned readback to the user word for word" in english
    assert "Never switch to another language during the session" in english


def test_language_changes_only_the_instruction_not_the_accepted_setup_shape() -> None:
    english = build_live_config("en-IN").model_dump(exclude={"system_instruction"})
    for language in ("mr-IN", "hi-IN"):
        config = build_live_config(language)
        assert config.model_dump(exclude={"system_instruction"}) == english
        # No language fields the model has not been tried with.
        assert config.speech_config is None
        assert config.input_audio_transcription is not None
        assert not config.input_audio_transcription.language_codes


def test_every_tool_is_declared_blocking() -> None:
    assert TOOL_BEHAVIOR is types.Behavior.BLOCKING
    [tool] = build_live_config().tools or []
    assert isinstance(tool, types.Tool) and tool.function_declarations is not None
    declared = {str(f.name): f for f in tool.function_declarations}

    assert sorted(declared) == sorted(
        [
            "propose_handoff",
            "check_product_stock",
            "search_company_documents",
            "find_dispatches",
            "propose_dispatch_update",
            "find_tickets",
            "propose_ticket",
            "find_escalations",
            "propose_escalation_decision",
            "propose_stock_update",
            "propose_workflow",
            "confirm_pending_action",
            "cancel_pending_action",
        ]
    )
    for source in TOOL_DECLARATIONS:
        function = declared[source.name]
        assert function.behavior is types.Behavior.BLOCKING, source.name
        assert function.parameters_json_schema == dict(source.parameters)
        assert function.parameters is None  # one schema field only
        assert function.description == source.description


def test_the_setup_message_carries_blocking_for_every_tool() -> None:
    # The session setup exactly as the SDK encodes it for Vertex, rendered offline.
    settings = Settings(_env_file=None, environment="test", google_cloud_project="demo-project")
    setup = render_setup(settings)["setup"]

    [tool] = setup["tools"]
    functions = tool["functionDeclarations"]
    assert [f["name"] for f in functions] == [d.name for d in TOOL_DECLARATIONS]
    assert all(f["behavior"] == "BLOCKING" for f in functions)
    assert setup["model"].startswith("projects/demo-project/locations/")


def test_translate_server_content() -> None:
    message = types.LiveServerMessage(
        server_content=types.LiveServerContent(
            input_transcription=types.Transcription(text="haan"),
            model_turn=types.Content(
                role="model",
                parts=[
                    types.Part(inline_data=types.Blob(data=b"\x01\x02", mime_type="audio/pcm")),
                    types.Part(text="thinking"),
                ],
            ),
            output_transcription=types.Transcription(text="Done."),
            interrupted=True,
            turn_complete=True,
        )
    )

    assert translate(message) == [
        UserTranscript("haan"),
        AssistantAudio(b"\x01\x02"),
        ModelNote("text_part"),  # not spoken or shown; counted for diagnosis
        AssistantTranscript("Done."),
        Interrupted(),
        TurnComplete(),
    ]


def test_translate_tool_calls() -> None:
    message = types.LiveServerMessage(
        tool_call=types.LiveServerToolCall(
            function_calls=[
                types.FunctionCall(id="f1", name="check_product_stock", args={"query": "MCB"}),
                types.FunctionCall(id="f2", name="search_company_documents", args=None),
            ]
        )
    )

    assert translate(message) == [
        ToolCalls(
            (
                ToolCallRequest("f1", "check_product_stock", {"query": "MCB"}),
                ToolCallRequest("f2", "search_company_documents", {}),
            )
        )
    ]


def test_translate_ignores_empty_messages() -> None:
    assert translate(types.LiveServerMessage()) == []


def _turn_complete(status: types.InteractionStatus | None) -> types.LiveServerMessage:
    return types.LiveServerMessage(
        server_content=types.LiveServerContent(turn_complete=True, interaction_status=status)
    )


def test_a_turn_still_in_progress_does_not_end_the_reply() -> None:
    # IN_PROGRESS: the server is still working and more output may follow.
    assert translate(_turn_complete(types.InteractionStatus.IN_PROGRESS)) == []


@pytest.mark.parametrize(
    "status",
    [
        None,
        types.InteractionStatus.INTERACTION_STATUS_UNSPECIFIED,
        types.InteractionStatus.IDLE,
        types.InteractionStatus.REQUIRES_ACTION,  # deprecated alias of IDLE
    ],
)
def test_a_finished_turn_ends_the_reply(status: types.InteractionStatus | None) -> None:
    assert translate(_turn_complete(status)) == [TurnComplete()]


def test_a_turn_with_content_still_in_progress_keeps_its_content() -> None:
    message = types.LiveServerMessage(
        server_content=types.LiveServerContent(
            output_transcription=types.Transcription(text="Checking."),
            turn_complete=True,
            interaction_status=types.InteractionStatus.IN_PROGRESS,
        )
    )
    assert translate(message) == [AssistantTranscript("Checking.")]


class FakeLiveSession:
    def __init__(self, turns: list[list[types.LiveServerMessage]]) -> None:
        self.turns = turns
        self.calls: list[tuple[str, dict[str, Any]]] = []

    async def send_client_content(self, **kwargs: Any) -> None:
        self.calls.append(("client_content", kwargs))

    async def send_realtime_input(self, **kwargs: Any) -> None:
        self.calls.append(("realtime_input", kwargs))

    async def send_tool_response(self, **kwargs: Any) -> None:
        self.calls.append(("tool_response", kwargs))

    async def receive(self) -> AsyncIterator[types.LiveServerMessage]:
        # Like the SDK: one turn per receive() call; nothing more once the connection closed.
        turn = self.turns.pop(0) if self.turns else []
        for message in turn:
            yield message


def _done() -> types.LiveServerMessage:
    return types.LiveServerMessage(server_content=types.LiveServerContent(turn_complete=True))


def test_events_loop_over_turns_until_the_connection_closes() -> None:
    session = GeminiModelSession(FakeLiveSession([[_done()], [_done()]]))

    async def collect() -> list[ModelEvent]:
        return [event async for event in session.events()]

    assert asyncio.run(collect()) == [
        TurnComplete(),
        TurnComplete(),
        ModelClosed("the Gemini Live connection closed"),
    ]


def test_inputs_map_to_the_live_api() -> None:
    fake = FakeLiveSession([])
    session = GeminiModelSession(fake)

    async def drive() -> None:
        await session.send_text("stock of MCB")
        await session.start_audio()
        await session.send_audio(b"\x00\x00")
        await session.end_audio()
        await session.send_tool_results([ToolCallResult("f1", "check_product_stock", {"a": 1})])
        await session.send_notice("The user pressed Confirm.")

    asyncio.run(drive())

    kinds = [(kind, sorted(kwargs)) for kind, kwargs in fake.calls]
    assert kinds == [
        ("client_content", ["turn_complete", "turns"]),
        ("realtime_input", ["activity_start"]),
        ("realtime_input", ["audio"]),
        ("realtime_input", ["activity_end"]),
        ("tool_response", ["function_responses"]),
        ("client_content", ["turn_complete", "turns"]),
    ]
    assert fake.calls[2][1]["audio"].mime_type == "audio/pcm;rate=16000"
    [response] = fake.calls[4][1]["function_responses"]
    assert (response.id, response.name, response.response) == (
        "f1",
        "check_product_stock",
        {"a": 1},
    )
    assert response.scheduling is None  # BLOCKING calls take no scheduling hint
    notice = fake.calls[5][1]
    assert notice["turn_complete"] is False
    assert notice["turns"].parts[0].text.startswith(NOTICE_PREFIX)


def test_a_failing_connection_raises_model_unavailable() -> None:
    class Broken(FakeLiveSession):
        async def receive(self) -> AsyncIterator[types.LiveServerMessage]:
            raise ConnectionError("reset")
            yield  # pragma: no cover

    session = GeminiModelSession(Broken([]))

    async def collect() -> None:
        async for _ in session.events():
            pass

    with pytest.raises(ModelUnavailable, match="ConnectionError"):
        asyncio.run(collect())


class _ClosesWith(FakeLiveSession):
    """Like the SDK: a closed connection is raised as APIError with the close code."""

    def __init__(self, code: int, reason: str) -> None:
        super().__init__([])
        self.code = code
        self.reason = reason

    async def receive(self) -> AsyncIterator[types.LiveServerMessage]:
        # What the SDK's raise_error() raises for WebSocket close codes (outside 4xx/5xx).
        raise errors.APIError(self.code, self.reason, None)
        yield  # pragma: no cover


def test_a_normal_close_by_gemini_ends_the_session_as_closed() -> None:
    session = GeminiModelSession(_ClosesWith(1000, "session over"))

    async def collect() -> list[ModelEvent]:
        return [event async for event in session.events()]

    assert asyncio.run(collect()) == [ModelClosed("Gemini Live closed the connection")]


def test_an_error_close_is_logged_with_its_code_and_reason(
    caplog: pytest.LogCaptureFixture,
) -> None:
    session = GeminiModelSession(_ClosesWith(1007, "Request contains an invalid argument."))

    async def collect() -> None:
        async for _ in session.events():
            pass

    with caplog.at_level(logging.ERROR), pytest.raises(ModelUnavailable) as caught:
        asyncio.run(collect())

    # The browser-safe message names only the error type ...
    assert str(caught.value) == "The Gemini Live connection failed (APIError)."
    # ... while the backend's log keeps the code and reason for diagnosis.
    assert "1007" in caplog.text
    assert "Request contains an invalid argument." in caplog.text


def test_opening_needs_a_project(tmp_path: Path) -> None:
    settings = Settings(_env_file=None, environment="test", google_cloud_project=None)

    async def open_it() -> None:
        async with open_gemini_session(settings):
            pass  # pragma: no cover

    with pytest.raises(ModelUnavailable, match="GOOGLE_CLOUD_PROJECT"):
        asyncio.run(open_it())


def test_connection_errors_become_a_safe_message(monkeypatch: pytest.MonkeyPatch) -> None:
    class NoNetworkClient:
        def __init__(self, **kwargs: Any) -> None:
            raise OSError("no network in tests")

    monkeypatch.setattr("app.services.live.gemini.genai.Client", NoNetworkClient)
    settings = Settings(_env_file=None, environment="test", google_cloud_project="demo-project")

    async def open_it() -> None:
        async with open_gemini_session(settings):
            pass  # pragma: no cover

    with pytest.raises(ModelUnavailable, match=r"Could not open a Gemini Live session \(OSError\)"):
        asyncio.run(open_it())


def test_translate_passes_on_a_finished_transcription() -> None:
    def heard(text: str | None, finished: bool | None) -> list[object]:
        content = types.LiveServerContent(
            input_transcription=types.Transcription(text=text, finished=finished)
        )
        return list(translate(types.LiveServerMessage(server_content=content)))

    assert heard("haan", True) == [UserTranscript("haan", finished=True)]
    assert heard(None, True) == [UserTranscript("", finished=True)]
    assert heard("haan", None) == [UserTranscript("haan")]
    assert heard(None, None) == []
