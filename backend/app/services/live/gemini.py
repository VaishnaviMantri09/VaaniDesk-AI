"""The Gemini Live model session (``LIVE_VOICE_MODE=gemini``). Every session is billed.

Opens a Live session on Vertex AI with Application Default Credentials (no API key), using
``GOOGLE_CLOUD_PROJECT``, ``GEMINI_LIVE_LOCATION`` (or ``GOOGLE_CLOUD_REGION``) and
``GEMINI_LIVE_MODEL``. Push-to-talk: automatic voice detection is off, and the browser's button
marks each turn (``activity_start`` / ``activity_end``). The model speaks its replies (24 kHz
PCM16) and both sides are transcribed. Tools are declared from ``TOOL_DECLARATIONS``, each one
BLOCKING (``TOOL_BEHAVIOR``); the model only *asks* for them, the conversation runs them through
the toolbox. The reply language the user chose (Marathi, Hindi or English) is set in the system
instruction (``prompt.build_system_instruction``) and holds for the whole session.

SDK notes (google-genai 3.7):
- ``AsyncSession.receive()`` stops after each turn, so ``events`` calls it in a loop until the
  connection closes.
- ``turn_complete`` comes with an ``interaction_status``. ``IN_PROGRESS`` means the server is
  still working and more output may follow, so only a turn that is complete *and* not in
  progress ends the reply for the browser (the SDK's own ``receive()`` draws the line the same
  way).
- Every close of the connection, even a normal one (code 1000), is raised as ``APIError``.
"""

import logging
from collections.abc import AsyncIterator
from contextlib import AsyncExitStack, asynccontextmanager
from typing import Any

from google import genai
from google.genai import errors, types

from app.core.config import Settings
from app.schemas.live import DEFAULT_LIVE_LANGUAGE, LiveLanguage
from app.services.assistant_tools import TOOL_DECLARATIONS
from app.services.live.model import (
    INPUT_AUDIO_RATE,
    AssistantAudio,
    AssistantTranscript,
    InputKind,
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
from app.services.live.prompt import build_system_instruction

logger = logging.getLogger(__name__)

NOTICE_PREFIX = "[App notice, not said by the user]"

NORMAL_CLOSURE = 1000
"""WebSocket close code for a normal close (e.g. Gemini ending the session at its own limit)."""

TOOL_BEHAVIOR = types.Behavior.BLOCKING
"""Every tool is BLOCKING: the model waits for the backend's function response before it goes on.

Gemini 3.8 Live calls functions asynchronously by default (the model may keep talking while a
call runs). Blocking keeps the read-back flow in order: the model can only read a proposal back
after the backend has validated it, and can only call an action done after
``confirm_pending_action`` has answered ``executed``. The confirmation gate itself is in the
backend toolbox and holds either way. Function responses therefore carry no ``scheduling``
(that field only applies to non-blocking calls).
"""


def build_live_config(language: LiveLanguage = DEFAULT_LIVE_LANGUAGE) -> types.LiveConnectConfig:
    """The session setup. Only the system instruction depends on ``language``: the other fields
    are the shape a paid session has already accepted. (The SDK also has transcription
    ``language_codes`` and ``speech_config.language_code``; they are not sent, since this model
    has not been tried with them and a refused setup would end a billed session.)"""
    return types.LiveConnectConfig(
        response_modalities=[types.Modality.AUDIO],
        system_instruction=build_system_instruction(language),
        tools=[
            types.Tool(
                function_declarations=[
                    types.FunctionDeclaration(
                        name=declaration.name,
                        description=declaration.description,
                        parameters_json_schema=dict(declaration.parameters),
                        behavior=TOOL_BEHAVIOR,
                    )
                    for declaration in TOOL_DECLARATIONS
                ]
            )
        ],
        input_audio_transcription=types.AudioTranscriptionConfig(),
        output_audio_transcription=types.AudioTranscriptionConfig(),
        realtime_input_config=types.RealtimeInputConfig(
            automatic_activity_detection=types.AutomaticActivityDetection(disabled=True)
        ),
    )


def _part_notes(part: types.Part) -> list[ModelNote]:
    """Parts of the reply's content this app does not act on (only audio is played)."""
    notes: list[ModelNote] = []
    if part.function_call is not None:
        # A function call inside the content, not in a tool call message. Not executed: the
        # Live API asks for tools with ``tool_call``. Noted so a test can tell this case apart
        # from "Gemini asked for nothing".
        notes.append(ModelNote("function_call_part", part.function_call.name or ""))
    if part.tool_call is not None:
        notes.append(ModelNote("server_tool_call_part"))
    if part.text:
        notes.append(ModelNote("thought_part" if part.thought else "text_part"))
    return notes


def translate(message: types.LiveServerMessage) -> list[ModelEvent]:
    """One server message as model events, in the order the conversation should see them.

    Only a ``tool_call`` message runs tools. Anything else that looks tool-related, or that this
    app ignores, becomes a ``ModelNote`` (diagnostics: counted and logged, never acted on).
    """
    events: list[ModelEvent] = []
    content = message.server_content
    if content is not None:
        heard = content.input_transcription
        if heard is not None and (heard.text or heard.finished):
            events.append(UserTranscript(heard.text or "", finished=bool(heard.finished)))
        interim = content.interim_input_transcription
        if interim is not None and interim.text:
            # Low-latency drafts of the same words; the final transcription is what counts.
            events.append(ModelNote("interim_transcription"))
        if content.model_turn is not None:
            for part in content.model_turn.parts or []:
                blob = part.inline_data
                if blob is not None and blob.data and (blob.mime_type or "").startswith("audio/"):
                    events.append(AssistantAudio(blob.data))
                events.extend(_part_notes(part))
        if content.output_transcription is not None and content.output_transcription.text:
            events.append(AssistantTranscript(content.output_transcription.text))
        if content.interrupted:
            events.append(Interrupted())
    if message.tool_call is not None:
        calls = message.tool_call.function_calls or []
        if not calls:
            events.append(ModelNote("empty_tool_call"))
        else:
            # Tool names only: the arguments come from the user's words and are never logged.
            logger.info(
                "Gemini asked for %d tool call(s): %s",
                len(calls),
                ", ".join(call.name or "<no name>" for call in calls),
            )
            for call in calls:
                if call.will_continue or call.partial_args:
                    # Streamed arguments are off (``stream_function_call_arguments`` not set).
                    events.append(ModelNote("partial_function_call", call.name or ""))
            events.append(
                ToolCalls(
                    tuple(
                        ToolCallRequest(
                            call_id=call.id or "",
                            name=call.name or "",
                            arguments=dict(call.args or {}),
                        )
                        for call in calls
                    )
                )
            )
    if message.tool_call_cancellation is not None:
        logger.info("Gemini cancelled tool calls %s", message.tool_call_cancellation.ids)
        events.append(ModelNote("tool_call_cancelled"))
    if message.go_away is not None:
        logger.info("Gemini will close the session in %s", message.go_away.time_left)
    if content is not None and content.turn_complete:
        in_progress = content.interaction_status == types.InteractionStatus.IN_PROGRESS
        # One line per turn: says why a turn ended without a reply (e.g. a malformed call).
        logger.info(
            "Gemini turn complete: status=%s reason=%s waiting_for_input=%s",
            content.interaction_status,
            content.turn_complete_reason,
            content.waiting_for_input,
        )
        if not in_progress:
            events.append(TurnComplete())
    return events


def usage_summary(usage: types.UsageMetadata) -> str:
    """Token counts from one usage report, for the backend's log (cost tracking; never words)."""

    def by_modality(details: list[types.ModalityTokenCount] | None) -> str:
        parts = [
            f"{d.modality.value.lower() if d.modality else 'other'} {d.token_count or 0}"
            for d in details or []
        ]
        return f" ({', '.join(parts)})" if parts else ""

    return (
        f"prompt {usage.prompt_token_count or 0}{by_modality(usage.prompt_tokens_details)}, "
        f"cached {usage.cached_content_token_count or 0}, "
        f"response {usage.response_token_count or 0}{by_modality(usage.response_tokens_details)}, "
        f"thoughts {usage.thoughts_token_count or 0}, "
        f"tool prompt {usage.tool_use_prompt_token_count or 0}, "
        f"total {usage.total_token_count or 0}"
    )


class GeminiModelSession:
    def __init__(self, session: Any) -> None:
        self._session = session

    @property
    def accepts(self) -> frozenset[InputKind]:
        return frozenset({"text", "audio"})

    async def send_text(self, text: str) -> None:
        await self._session.send_client_content(
            turns=types.Content(role="user", parts=[types.Part(text=text)]), turn_complete=True
        )

    async def start_audio(self) -> None:
        await self._session.send_realtime_input(activity_start=types.ActivityStart())

    async def send_audio(self, pcm16: bytes) -> None:
        await self._session.send_realtime_input(
            audio=types.Blob(data=pcm16, mime_type=f"audio/pcm;rate={INPUT_AUDIO_RATE}")
        )

    async def end_audio(self) -> None:
        await self._session.send_realtime_input(activity_end=types.ActivityEnd())

    async def send_tool_results(self, results: list[ToolCallResult]) -> None:
        await self._session.send_tool_response(
            function_responses=[
                types.FunctionResponse(id=r.call_id or None, name=r.name, response=r.result)
                for r in results
            ]
        )

    async def send_notice(self, text: str) -> None:
        # Context only (turn_complete=False): the model reads it with the next turn.
        await self._session.send_client_content(
            turns=types.Content(role="user", parts=[types.Part(text=f"{NOTICE_PREFIX} {text}")]),
            turn_complete=False,
        )

    async def events(self) -> AsyncIterator[ModelEvent]:
        while True:
            received = False
            try:
                async for message in self._session.receive():
                    received = True
                    if message.usage_metadata is not None:
                        logger.info("Gemini usage: %s", usage_summary(message.usage_metadata))
                    for event in translate(message):
                        yield event
            except errors.APIError as exc:
                # The close code and reason, for the backend's terminal only (never the browser).
                if exc.code == NORMAL_CLOSURE:
                    logger.info("Gemini Live closed the connection normally: %s", exc)
                    yield ModelClosed("Gemini Live closed the connection")
                    return
                logger.error("Gemini Live connection failed: %s", exc)
                raise ModelUnavailable(
                    f"The Gemini Live connection failed ({type(exc).__name__})."
                ) from exc
            except Exception as exc:
                logger.error("Gemini Live connection failed: %r", exc)
                raise ModelUnavailable(
                    f"The Gemini Live connection failed ({type(exc).__name__})."
                ) from exc
            if not received:
                yield ModelClosed("the Gemini Live connection closed")
                return


@asynccontextmanager
async def open_gemini_session(
    settings: Settings, language: LiveLanguage = DEFAULT_LIVE_LANGUAGE
) -> AsyncIterator[GeminiModelSession]:
    """Opens one billed Gemini Live session whose replies are in ``language``. Raises
    ``ModelUnavailable`` with a safe message."""
    if not settings.google_cloud_project:
        raise ModelUnavailable("GOOGLE_CLOUD_PROJECT is not set in backend/.env.")
    async with AsyncExitStack() as stack:
        try:
            client = genai.Client(
                vertexai=True,
                project=settings.google_cloud_project,
                location=settings.live_location,
            )
            session = await stack.enter_async_context(
                client.aio.live.connect(
                    model=settings.gemini_live_model, config=build_live_config(language)
                )
            )
        except Exception as exc:
            logger.error("Could not open a Gemini Live session: %r", exc)
            raise ModelUnavailable(
                f"Could not open a Gemini Live session ({type(exc).__name__}). Check the model, "
                "region and Application Default Credentials."
            ) from exc
        logger.info(
            "Gemini Live session open: %s in %s, replies in %s",
            settings.gemini_live_model,
            settings.live_location,
            language,
        )
        yield GeminiModelSession(session)
