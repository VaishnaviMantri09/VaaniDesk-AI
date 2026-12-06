"""What a live session needs from a model, whether Gemini Live or the offline stand-in.

A ``ModelSession`` takes the user's input (typed text, or push-to-talk audio between
``start_audio`` and ``end_audio``) and produces a stream of ``ModelEvent``. When it asks for tools
(``ToolCalls``), the caller runs them and answers with ``send_tool_results``; the model then
carries on. The model never runs a tool itself.
"""

from collections.abc import AsyncIterator
from dataclasses import dataclass, field
from typing import Literal, Protocol

INPUT_AUDIO_RATE = 16_000
"""Push-to-talk audio from the browser: 16-bit little-endian mono PCM at this rate."""

OUTPUT_AUDIO_RATE = 24_000
"""Spoken replies sent to the browser: 16-bit little-endian mono PCM at this rate."""


@dataclass(frozen=True)
class ToolCallRequest:
    call_id: str
    name: str
    arguments: dict[str, object] = field(default_factory=dict)


@dataclass(frozen=True)
class ToolCallResult:
    call_id: str
    name: str
    result: dict[str, object]


@dataclass(frozen=True)
class UserTranscript:
    """Words the user said (a transcription chunk, exactly as received) or typed.

    ``finished`` is the provider saying the transcription of this turn is complete (Gemini's
    ``Transcription.finished``); ``text`` may then be empty.
    """

    text: str
    finished: bool = False


@dataclass(frozen=True)
class AssistantTranscript:
    """Text of the assistant's reply (a chunk of the spoken reply, or the whole typed reply)."""

    text: str


@dataclass(frozen=True)
class AssistantAudio:
    pcm16: bytes


@dataclass(frozen=True)
class ToolCalls:
    calls: tuple[ToolCallRequest, ...]


@dataclass(frozen=True)
class TurnComplete:
    pass


@dataclass(frozen=True)
class Interrupted:
    """The user started speaking over the reply; the browser should stop playback."""


@dataclass(frozen=True)
class ModelNote:
    """Something the model sent that this app does not act on, kept for diagnosis only.

    ``kind`` names the shape (for example ``function_call_part``: a function call inside the
    reply's content instead of a tool call message) and ``detail`` is at most a tool name.
    Never any words the user or the model said.
    """

    kind: str
    detail: str = ""


@dataclass(frozen=True)
class ModelClosed:
    """The model ended the conversation (e.g. the provider closed the connection)."""

    reason: str


ModelEvent = (
    UserTranscript
    | AssistantTranscript
    | AssistantAudio
    | ToolCalls
    | TurnComplete
    | Interrupted
    | ModelNote
    | ModelClosed
)

InputKind = Literal["text", "audio"]


class ModelUnavailable(RuntimeError):
    """The model session could not be opened, or failed. The message is safe to show."""


class ModelSession(Protocol):
    @property
    def accepts(self) -> frozenset[InputKind]:
        """Which kinds of user input this model takes."""
        ...

    async def send_text(self, text: str) -> None: ...

    async def start_audio(self) -> None: ...

    async def send_audio(self, pcm16: bytes) -> None: ...

    async def end_audio(self) -> None: ...

    async def send_tool_results(self, results: list[ToolCallResult]) -> None: ...

    async def send_notice(self, text: str) -> None:
        """Tells the model something the user did outside the conversation (a button press)."""
        ...

    def events(self) -> AsyncIterator[ModelEvent]: ...
