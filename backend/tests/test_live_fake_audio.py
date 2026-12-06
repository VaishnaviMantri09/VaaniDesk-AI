"""The local audio test mode (LIVE_VOICE_MODE=fake_audio): deterministic, local-only, no Gemini."""

import asyncio
import json
import math
import struct
import sys
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError
from starlette.testclient import WebSocketTestSession

from app.api.routes.voice import get_model_factory
from app.core.config import Settings, get_settings
from app.main import create_app
from app.services.live.fake_audio import (
    REPLY_TEXT_PARTS,
    FakeAudioModelSession,
    chime_chunks,
    chime_pcm16,
    describe_turn,
)
from app.services.live.model import (
    AssistantAudio,
    AssistantTranscript,
    Interrupted,
    ModelEvent,
    TurnComplete,
    UserTranscript,
)

URL = "/api/v1/voice/live"
ORIGIN = {"origin": "http://localhost:3000"}
LOCAL = ("127.0.0.1", 50000)


def _tone_frame(samples: int = 1600, amplitude: float = 0.3) -> bytes:
    """100 ms of a 440 Hz tone at 16 kHz, as the browser sends it."""
    values = [
        round(amplitude * 32767 * math.sin(2 * math.pi * 440 * i / 16000)) for i in range(samples)
    ]
    return struct.pack(f"<{samples}h", *values)


# --- The reply audio ---


def test_chime_is_800_ms_of_pcm16_at_24_khz_in_100_ms_chunks() -> None:
    pcm = chime_pcm16()
    chunks = chime_chunks()

    assert len(pcm) == 24_000 * 2 * 8 // 10
    assert [len(c) for c in chunks] == [4_800] * 8
    assert b"".join(chunks) == pcm
    samples = struct.unpack(f"<{len(pcm) // 2}h", pcm)
    assert samples[0] == 0 and abs(samples[-1]) < 200  # faded in and out
    assert max(abs(s) for s in samples) == pytest.approx(0.25 * 32767, rel=0.01)


def test_chime_is_identical_every_time() -> None:
    assert chime_pcm16() == chime_pcm16()


@pytest.mark.parametrize(
    ("frames", "total", "peak", "text"),
    [
        (16, 51_200, 9_000, "Local audio test: heard 1.6 s of audio in 16 frames."),
        (1, 3_200, 1, "Local audio test: heard 0.1 s of audio in 1 frame."),
        (
            5,
            16_000,
            0,
            "Local audio test: heard 0.5 s of audio in 5 frames, but it was silent. "
            "Check the microphone.",
        ),
        (0, 0, 0, "Local audio test: no audio arrived in this turn."),
    ],
)
def test_describe_turn(frames: int, total: int, peak: int, text: str) -> None:
    assert describe_turn(frames, total, peak) == text


# --- The model on its own ---


async def _collect(model: FakeAudioModelSession, until: type, limit: int = 40) -> list[ModelEvent]:
    stream = model.events()
    events: list[ModelEvent] = []
    while len(events) < limit:
        event = await asyncio.wait_for(anext(stream), timeout=2)
        events.append(event)
        if isinstance(event, until):
            break
    return events


def test_spoken_turn_gets_measured_transcript_text_and_chime() -> None:
    async def scenario() -> list[ModelEvent]:
        model = FakeAudioModelSession(chunk_delay_seconds=0)
        assert model.accepts == frozenset({"audio", "text"})
        await model.start_audio()
        for _ in range(15):
            await model.send_audio(_tone_frame())
        await model.send_audio(_tone_frame(samples=800))  # the shorter last frame
        await model.end_audio()
        return await _collect(model, TurnComplete)

    events = asyncio.run(scenario())

    assert events[0] == UserTranscript("Local audio test: heard 1.6 s of audio in 16 frames.")
    texts = [e.text for e in events if isinstance(e, AssistantTranscript)]
    audio = [e.pcm16 for e in events if isinstance(e, AssistantAudio)]
    assert texts == list(REPLY_TEXT_PARTS)
    assert b"".join(audio) == chime_pcm16()
    assert isinstance(events[-1], TurnComplete)


def test_silent_audio_is_reported_as_silent() -> None:
    async def scenario() -> list[ModelEvent]:
        model = FakeAudioModelSession(chunk_delay_seconds=0)
        await model.start_audio()
        await model.send_audio(bytes(3_200))
        await model.end_audio()
        return await _collect(model, UserTranscript)

    [event] = asyncio.run(scenario())

    assert isinstance(event, UserTranscript) and "silent" in event.text


def test_typed_turn_gets_the_same_reply_without_a_user_transcript() -> None:
    async def scenario() -> list[ModelEvent]:
        model = FakeAudioModelSession(chunk_delay_seconds=0)
        await model.send_text("hello")
        return await _collect(model, TurnComplete)

    events = asyncio.run(scenario())

    assert not any(isinstance(e, UserTranscript) for e in events)
    assert [e.text for e in events if isinstance(e, AssistantTranscript)] == list(REPLY_TEXT_PARTS)


def test_a_new_turn_during_the_reply_interrupts_it() -> None:
    async def scenario() -> list[ModelEvent]:
        model = FakeAudioModelSession(chunk_delay_seconds=0.2)
        await model.send_text("first")
        stream = model.events()
        first = await asyncio.wait_for(anext(stream), timeout=2)
        await model.start_audio()  # the user starts talking over the reply
        rest: list[ModelEvent] = [first]
        while True:
            try:
                rest.append(await asyncio.wait_for(anext(stream), timeout=0.5))
            except TimeoutError:
                return rest

    events = asyncio.run(scenario())

    assert isinstance(events[-1], Interrupted)
    assert not any(isinstance(e, TurnComplete) for e in events)


# --- Settings: local only, never alongside Gemini ---


@pytest.mark.parametrize("environment", ["staging", "production"])
def test_fake_audio_is_refused_when_deployed(environment: str) -> None:
    with pytest.raises(ValidationError, match="local testing only"):
        Settings(_env_file=None, environment=environment, live_voice_mode="fake_audio")


@pytest.mark.parametrize("environment", ["local", "test"])
def test_fake_audio_is_allowed_locally(environment: str) -> None:
    settings = Settings(_env_file=None, environment=environment, live_voice_mode="fake_audio")
    assert settings.live_voice_mode == "fake_audio"


def test_gemini_mode_is_unchanged_by_the_test_mode() -> None:
    settings = Settings(_env_file=None, environment="production", live_voice_mode="gemini")
    assert settings.live_voice_mode == "gemini"


# --- Over the real WebSocket route ---


def _client(tmp_path: Path) -> TestClient:
    settings = Settings(
        _env_file=None,
        environment="test",
        live_voice_enabled=True,
        live_voice_mode="fake_audio",
        demo_store_path=tmp_path / "demo" / "store.json",
    )
    app = create_app(settings)
    app.dependency_overrides[get_settings] = lambda: settings
    return TestClient(app, client=LOCAL)


def _receive_until(ws: WebSocketTestSession, kind: str) -> tuple[list[dict[str, Any]], list[bytes]]:
    messages: list[dict[str, Any]] = []
    audio: list[bytes] = []
    while True:
        frame = ws.receive()
        if frame.get("bytes") is not None:
            audio.append(frame["bytes"])
            continue
        message = json.loads(frame["text"])
        messages.append(message)
        if message["type"] == kind:
            return messages, audio


def test_fake_audio_session_over_the_websocket(tmp_path: Path) -> None:
    with _client(tmp_path) as client, client.websocket_connect(URL, headers=ORIGIN) as ws:
        ready = ws.receive_json()
        ws.send_json({"type": "audio_start"})
        for _ in range(10):
            ws.send_bytes(_tone_frame())
        ws.send_json({"type": "audio_end"})
        messages, audio = _receive_until(ws, "turn_complete")
        ws.send_json({"type": "end"})
        ended = _receive_until(ws, "ended")[0][-1]

    assert ready["mode"] == "fake_audio"
    assert ready["accepts"] == ["audio", "text"]
    assert (ready["input_sample_rate"], ready["output_sample_rate"]) == (16_000, 24_000)
    transcripts = [(m["role"], m["text"]) for m in messages if m["type"] == "transcript"]
    assert transcripts == [
        ("user", "Local audio test: heard 1.0 s of audio in 10 frames."),
        ("assistant", REPLY_TEXT_PARTS[0]),
        ("assistant", REPLY_TEXT_PARTS[1]),
    ]
    assert audio == chime_chunks()
    assert ended == {"type": "ended", "reason": "client_ended"}


def test_the_real_frame_checks_still_apply_in_fake_mode(tmp_path: Path) -> None:
    with _client(tmp_path) as client, client.websocket_connect(URL, headers=ORIGIN) as ws:
        ws.receive_json()
        ws.send_bytes(_tone_frame())  # before audio_start
        outside = ws.receive_json()
        ws.send_json({"type": "audio_start"})
        ws.send_bytes(b"\x00\x01\x02")  # half a sample
        odd = ws.receive_json()
        ws.send_bytes(bytes(32_002))  # over one second
        large = ws.receive_json()
        ws.send_json({"type": "end"})
        _receive_until(ws, "ended")

    assert outside["code"] == "audio_outside_turn"
    assert odd["code"] == "frame_too_large"
    assert large["code"] == "frame_too_large"


def test_fake_mode_never_imports_the_gemini_client(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # monkeypatch puts the module back afterwards, so other tests keep the same module object.
    monkeypatch.delitem(sys.modules, "app.services.live.gemini", raising=False)
    with _client(tmp_path) as client, client.websocket_connect(URL, headers=ORIGIN) as ws:
        ready = ws.receive_json()
        ws.send_json({"type": "end"})
        _receive_until(ws, "ended")
        overridden = get_model_factory in client.app.dependency_overrides  # type: ignore[attr-defined]

    assert ready["mode"] == "fake_audio"
    assert not overridden  # the real model factory ran
    assert "app.services.live.gemini" not in sys.modules
