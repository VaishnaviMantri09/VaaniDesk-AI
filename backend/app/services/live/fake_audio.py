"""Local audio test model (``LIVE_VOICE_MODE=fake_audio``): no Gemini, no network, no cost.

It exists to check the browser's real microphone → audio-frame → backend path and the reply
playback, before any billed Gemini session. It takes push-to-talk audio exactly as the Gemini
mode does (the same ``audio_start`` / binary PCM16 16 kHz frames / ``audio_end`` sequence, after
``LiveConversation`` has applied the same frame checks) and answers every turn with fixed,
deterministic output:

- a user transcript that measures what arrived ("heard 1.6 s of audio in 16 frames"), or says
  the audio was silent, so a tester can see the frames really reached the backend;
- a fixed assistant transcript, in two chunks (like a streamed reply);
- a 0.8-second two-tone test chime (PCM16 24 kHz, 100 ms chunks, the reply audio format);
- ``turn_complete``.

Starting a new turn (speech or typed) while the chime is still streaming sends ``interrupted``,
as Gemini does when the user talks over it. It never calls tools and never writes demo data.

Local testing only: the settings refuse this mode when ``ENVIRONMENT`` is staging or production,
and it cannot be combined with Gemini mode (``LIVE_VOICE_MODE`` takes one value).
"""

import asyncio
import contextlib
import logging
import math
import struct
from collections.abc import AsyncIterator

from app.services.live.model import (
    INPUT_AUDIO_RATE,
    OUTPUT_AUDIO_RATE,
    AssistantAudio,
    AssistantTranscript,
    InputKind,
    Interrupted,
    ModelEvent,
    ToolCallResult,
    TurnComplete,
    UserTranscript,
)

logger = logging.getLogger(__name__)

REPLY_TEXT_PARTS = (
    "Local audio test reply. ",
    "You should hear a short two-tone chime. No Gemini call was made.",
)
"""The assistant transcript of every reply, as the two chunks it is sent in."""

CHIME_TONES_HZ = (660.0, 880.0)
CHIME_TONE_SECONDS = 0.4
CHIME_AMPLITUDE = 0.25
CHUNK_SECONDS = 0.1
_FADE_SECONDS = 0.01


def chime_pcm16(rate: int = OUTPUT_AUDIO_RATE) -> bytes:
    """The test chime: two tones, faded in and out (no clicks), 16-bit little-endian mono."""
    per_tone = round(rate * CHIME_TONE_SECONDS)
    fade = round(rate * _FADE_SECONDS)
    samples: list[int] = []
    for freq in CHIME_TONES_HZ:
        for i in range(per_tone):
            envelope = min(1.0, i / fade, (per_tone - 1 - i) / fade)
            value = CHIME_AMPLITUDE * envelope * math.sin(2 * math.pi * freq * i / rate)
            samples.append(round(value * 32767))
    return struct.pack(f"<{len(samples)}h", *samples)


def chime_chunks(rate: int = OUTPUT_AUDIO_RATE) -> list[bytes]:
    """The chime split into 100 ms chunks (whole samples)."""
    pcm = chime_pcm16(rate)
    size = round(rate * CHUNK_SECONDS) * 2
    return [pcm[i : i + size] for i in range(0, len(pcm), size)]


def describe_turn(frames: int, total_bytes: int, peak: int) -> str:
    """The user transcript for one spoken turn (a pure function of what arrived)."""
    seconds = total_bytes / (INPUT_AUDIO_RATE * 2)
    heard = f"heard {seconds:.1f} s of audio in {frames} frame{'s' if frames != 1 else ''}"
    if total_bytes == 0:
        return "Local audio test: no audio arrived in this turn."
    if peak == 0:
        return f"Local audio test: {heard}, but it was silent. Check the microphone."
    return f"Local audio test: {heard}."


class FakeAudioModelSession:
    """A deterministic stand-in for Gemini Live that takes audio and replies with a chime."""

    def __init__(self, *, chunk_delay_seconds: float = 0.05) -> None:
        # Chunks stream at about twice real time, like a model reply.
        self._chunk_delay = chunk_delay_seconds
        self._events: asyncio.Queue[ModelEvent] = asyncio.Queue()
        self._reply: asyncio.Task[None] | None = None
        self._frames = 0
        self._bytes = 0
        self._peak = 0
        self._sizes: set[int] = set()

    @property
    def accepts(self) -> frozenset[InputKind]:
        return frozenset({"audio", "text"})

    async def send_text(self, text: str) -> None:
        # LiveConversation has already shown the typed words as the user's transcript.
        await self._interrupt()
        self._start_reply()

    async def start_audio(self) -> None:
        await self._interrupt()
        self._frames = self._bytes = self._peak = 0
        self._sizes = set()

    async def send_audio(self, pcm16: bytes) -> None:
        # Frames arrive already checked (whole 16-bit samples, at most one second each).
        self._frames += 1
        self._bytes += len(pcm16)
        self._sizes.add(len(pcm16))
        if pcm16:
            samples = struct.unpack(f"<{len(pcm16) // 2}h", pcm16)
            self._peak = max(self._peak, max(abs(s) for s in samples))

    async def end_audio(self) -> None:
        logger.info(
            "Local audio test turn: %d frames, %d bytes (%.2f s at %d Hz), frame sizes %s, "
            "peak %d of 32767",
            self._frames,
            self._bytes,
            self._bytes / (INPUT_AUDIO_RATE * 2),
            INPUT_AUDIO_RATE,
            sorted(self._sizes),
            self._peak,
        )
        await self._events.put(UserTranscript(describe_turn(self._frames, self._bytes, self._peak)))
        self._start_reply()

    async def send_tool_results(self, results: list[ToolCallResult]) -> None:
        # This model never asks for tools.
        return None

    async def send_notice(self, text: str) -> None:
        return None

    async def events(self) -> AsyncIterator[ModelEvent]:
        try:
            while True:
                yield await self._events.get()
        finally:
            if self._reply is not None:
                self._reply.cancel()

    # --- The reply ---

    def _start_reply(self) -> None:
        self._reply = asyncio.create_task(self._speak(), name="fake-audio-reply")

    async def _speak(self) -> None:
        chunks = chime_chunks()
        half = len(chunks) // 2
        await self._events.put(AssistantTranscript(REPLY_TEXT_PARTS[0]))
        for index, chunk in enumerate(chunks):
            if index == half:
                await self._events.put(AssistantTranscript(REPLY_TEXT_PARTS[1]))
            await self._events.put(AssistantAudio(chunk))
            await asyncio.sleep(self._chunk_delay)
        await self._events.put(TurnComplete())

    async def _interrupt(self) -> None:
        reply = self._reply
        self._reply = None
        if reply is None or reply.done():
            return
        reply.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await reply
        await self._events.put(Interrupted())
