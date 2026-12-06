"""What happened in one live session, in counts: never the words that were said.

The conversation feeds it as the session runs: turns, transcript *lengths*, tool calls and their
outcomes, and the audio counters. When the session ends the toolbox keeps the result in memory as
a ``SessionSummary`` (for the free simulation script and tests). Nothing here is saved: the
conversation is not recorded, so transcript text and audio are never kept, in the demo store or
anywhere else. The backend's log lines carry counts too, never words.

The audio counters are the evidence that a voice session really was one: bytes of microphone
audio sent to the model and bytes of spoken reply received from it.
"""

from datetime import datetime
from typing import Literal

from app.schemas.actions import SessionMetrics, SessionSummary, ToolCallNote
from app.services.live.model import INPUT_AUDIO_RATE, OUTPUT_AUDIO_RATE

MAX_TURNS_TRACKED = 400
MAX_TOOL_NOTES = 400
MAX_SUMMARY_CHARS = 300
MAX_NOTE_KINDS = 40

Role = Literal["user", "assistant"]


class SessionLog:
    def __init__(self, session_id: str, mode: str, started_at: datetime) -> None:
        self.session_id = session_id
        self.mode = mode
        self.started_at = started_at
        self.metrics = SessionMetrics()
        self._tools: list[ToolCallNote] = []
        self._spoken_turns: list[int] = []
        # Turn numbers in which some words of the user arrived (the numbers only, not the words).
        self._heard_turns: set[int] = set()

    # --- Feeding ---

    def user_turn(self, *, spoken: bool, turn: int | None = None) -> None:
        self.metrics.user_turns += 1
        if spoken:
            self.metrics.spoken_turns += 1
            if turn is not None and len(self._spoken_turns) < MAX_TURNS_TRACKED:
                self._spoken_turns.append(turn)
        else:
            self.metrics.typed_turns += 1

    def add(self, role: Role, text: str, turn: int) -> None:
        """Counts a transcript chunk's characters. The text itself is not kept."""
        if not text:
            return
        if role == "user":
            self.metrics.user_transcript_chars += len(text)
            if text.strip() and len(self._heard_turns) < MAX_TURNS_TRACKED:
                self._heard_turns.add(turn)
        else:
            self.metrics.assistant_transcript_chars += len(text)

    def tool(self, turn: int, name: str, outcome: str, summary: str | None = None) -> None:
        self.metrics.tool_calls += 1
        if len(self._tools) < MAX_TOOL_NOTES:
            self._tools.append(
                ToolCallNote(
                    turn=turn,
                    name=name[:80],
                    outcome=outcome[:40],
                    summary=summary[:MAX_SUMMARY_CHARS] if summary else None,
                )
            )

    def note(self, kind: str, detail: str = "") -> None:
        """Counts something the model sent that the app does not act on (diagnostics)."""
        key = f"{kind}:{detail[:80]}" if detail else kind
        notes = self.metrics.model_notes
        if key in notes or len(notes) < MAX_NOTE_KINDS:
            notes[key] = notes.get(key, 0) + 1

    def audio_in(self, size: int) -> None:
        self.metrics.audio_in_bytes += size

    def audio_out(self, size: int) -> None:
        self.metrics.audio_out_bytes += size

    def model_turn_complete(self) -> None:
        self.metrics.model_turns_completed += 1

    # --- Reading ---

    def untranscribed_turns(self) -> list[int]:
        """Spoken turns with no transcription of the user's words."""
        return [turn for turn in self._spoken_turns if turn not in self._heard_turns]

    def summary(self, ended_at: datetime, end_reason: str) -> SessionSummary:
        metrics = self.metrics.model_copy(
            update={
                "audio_in_seconds": round(self.metrics.audio_in_bytes / (INPUT_AUDIO_RATE * 2), 2),
                "audio_out_seconds": round(
                    self.metrics.audio_out_bytes / (OUTPUT_AUDIO_RATE * 2), 2
                ),
                "model_notes": dict(self.metrics.model_notes),
            }
        )
        return SessionSummary(
            id=self.session_id,
            mode=self.mode,
            started_at=self.started_at,
            ended_at=ended_at,
            end_reason=end_reason,
            tool_calls=[note.model_copy() for note in self._tools],
            metrics=metrics,
            untranscribed_turns=self.untranscribed_turns(),
        )
