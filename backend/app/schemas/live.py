"""Messages on the live voice WebSocket (``/api/v1/voice/live``).

Browser → backend:
- JSON text frames: one ``ClientMessage``.
- Binary frames: push-to-talk audio, 16-bit little-endian mono PCM at 16 kHz, sent only between
  ``audio_start`` and ``audio_end``.

Backend → browser:
- JSON text frames: one ``ServerMessage``.
- Binary frames: the spoken reply, 16-bit little-endian mono PCM at 24 kHz.
"""

from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field

MAX_TYPED_LENGTH = 500
"""Longest typed message, in characters."""

MAX_CONTROL_FRAME_BYTES = 4_096
"""Largest JSON frame the browser may send."""

MAX_AUDIO_FRAME_BYTES = 32_000
"""Largest audio frame: one second of 16 kHz PCM16."""

MAX_AUDIO_SECONDS_PER_TURN = 30
"""Longest push-to-talk turn; the turn is ended for the user beyond this."""

MAX_USER_TURNS = 100
"""Most user turns (typed or spoken) in one session."""


class _ClientMessage(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid", str_strip_whitespace=True)


class TextInput(_ClientMessage):
    type: Literal["text"]
    text: str = Field(min_length=1, max_length=MAX_TYPED_LENGTH)


class AudioStart(_ClientMessage):
    type: Literal["audio_start"]


class AudioEnd(_ClientMessage):
    type: Literal["audio_end"]


class ConfirmAction(_ClientMessage):
    """The on-screen Confirm button on a pending action's card."""

    type: Literal["confirm_action"]
    action_id: str = Field(min_length=1, max_length=40)


class CancelAction(_ClientMessage):
    type: Literal["cancel_action"]
    action_id: str = Field(min_length=1, max_length=40)


class EndSession(_ClientMessage):
    type: Literal["end"]


class RequestHandoff(_ClientMessage):
    """The "Hand off to a person" button. Proposes a handoff; it still needs Confirm."""

    type: Literal["request_handoff"]


ClientMessage = Annotated[
    TextInput | AudioStart | AudioEnd | ConfirmAction | CancelAction | EndSession | RequestHandoff,
    Field(discriminator="type"),
]


# --- Backend → browser ---

LiveMode = Literal["offline", "gemini", "fake_audio"]
"""``fake_audio`` is the local audio test mode (app/services/live/fake_audio.py)."""

LiveLanguage = Literal["mr-IN", "hi-IN", "en-IN"]
"""The reply language the user chose on the page (Marathi, Hindi or English), sent as the
socket URL's ``?language=`` parameter. It holds for the whole session; changing it on the page
applies to the next session."""

LIVE_LANGUAGES: tuple[LiveLanguage, ...] = ("mr-IN", "hi-IN", "en-IN")
DEFAULT_LIVE_LANGUAGE: LiveLanguage = "en-IN"
"""Used when the URL names no language (older pages, scripts and tests)."""

EndReason = Literal[
    "client_ended",
    "client_disconnected",
    "time_limit",
    "turn_limit",
    "model_closed",
    "model_error",
]

ErrorCode = Literal[
    "disabled",
    "billing_not_accepted",
    "busy",
    "limit_reached",
    "model_unavailable",
    "invalid_message",
    "frame_too_large",
    "text_not_supported",
    "audio_not_supported",
    "audio_outside_turn",
    "audio_too_long",
    "action_not_pending",
    "handoff_refused",
]


class Ready(BaseModel):
    type: Literal["ready"] = "ready"
    session_id: str
    mode: LiveMode
    language: LiveLanguage
    accepts: list[Literal["text", "audio"]]
    max_session_seconds: int
    input_sample_rate: int
    output_sample_rate: int


class Transcript(BaseModel):
    type: Literal["transcript"] = "transcript"
    role: Literal["user", "assistant"]
    text: str


class ToolActivity(BaseModel):
    """A tool the backend ran for the model. ``result`` is the full result for the read-only
    stock lookup (sample data, shown on the page); other tools send only the outcome."""

    type: Literal["tool"] = "tool"
    name: str
    outcome: str
    result: dict[str, object] | None = None


class PendingActionCard(BaseModel):
    """Show a confirmation card with Confirm and Cancel buttons."""

    type: Literal["pending_action"] = "pending_action"
    action: dict[str, object]


class ActionResolved(BaseModel):
    """Remove the card for ``action_id``: it was executed, cancelled, expired or replaced."""

    type: Literal["action_resolved"] = "action_resolved"
    action_id: str
    outcome: str
    result: dict[str, object] | None = None


class TurnDone(BaseModel):
    type: Literal["turn_complete"] = "turn_complete"


class PlaybackInterrupted(BaseModel):
    type: Literal["interrupted"] = "interrupted"


class ErrorNotice(BaseModel):
    type: Literal["error"] = "error"
    code: ErrorCode
    message: str


class Ended(BaseModel):
    type: Literal["ended"] = "ended"
    reason: EndReason


ServerMessage = (
    Ready
    | Transcript
    | ToolActivity
    | PendingActionCard
    | ActionResolved
    | TurnDone
    | PlaybackInterrupted
    | ErrorNotice
    | Ended
)
