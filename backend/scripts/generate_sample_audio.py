"""Generate the audio for the sample conversations with Gemini text-to-speech (billed, a few cents).

The sample conversations (frontend/src/lib/mock/assistant-sessions.ts) are text. This speaks each
line with Gemini TTS on Vertex AI (two voices: team member and assistant), joins the lines of a
conversation with short pauses, and writes:

- frontend/public/audio/samples/<SESSION_ID>.m4a   (AAC, via macOS ``afconvert``)
- frontend/src/lib/voice/sample-audio.json          (duration and per-line start/end seconds)

Export the conversations first (the mock imports "server-only", which plain Node cannot resolve):

    grep -v '^import "server-only";' frontend/src/lib/mock/assistant-sessions.ts > /tmp/s.ts
    node --experimental-strip-types -e "import('/tmp/s.ts').then(m => \
      require('fs').writeFileSync('/tmp/sessions.json', JSON.stringify(m.assistantSessions)))"
    backend/.venv/bin/python backend/scripts/generate_sample_audio.py /tmp/sessions.json

Auth: application default credentials and GOOGLE_CLOUD_PROJECT from backend/.env. The TTS model is
served from the ``global`` location (not us-central1) for this project.
"""

from __future__ import annotations

import io
import json
import re
import subprocess
import sys
import tempfile
import wave
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from google import genai
from google.genai import types

MODEL = "gemini-3.8-flash-tts"
VOICES = {"user": "Puck", "assistant": "Kore"}
RATE = 24_000
GAP_SECONDS = 0.6
LEAD_SECONDS = 0.3

ROOT = Path(__file__).resolve().parents[2]
AUDIO_DIR = ROOT / "frontend" / "public" / "audio" / "samples"
MANIFEST = ROOT / "frontend" / "src" / "lib" / "voice" / "sample-audio.json"


def env_value(name: str) -> str:
    for line in (ROOT / "backend" / ".env").read_text().splitlines():
        if line.startswith(f"{name}="):
            return line.split("=", 1)[1].strip()
    raise SystemExit(f"{name} is not set in backend/.env")


def speak(client: genai.Client, text: str, language: str, role: str) -> bytes:
    """16-bit mono PCM at RATE for one line. Retries twice on an empty or failed response."""
    config = types.GenerateContentConfig(
        response_modalities=["AUDIO"],
        speech_config=types.SpeechConfig(
            language_code=language,
            voice_config=types.VoiceConfig(
                prebuilt_voice_config=types.PrebuiltVoiceConfig(voice_name=VOICES[role])
            ),
        ),
    )
    last: Exception | None = None
    for _ in range(3):
        try:
            response = client.models.generate_content(model=MODEL, contents=text, config=config)
            part = response.candidates[0].content.parts[0].inline_data
            pcm = to_pcm(part.data or b"", part.mime_type or "")
            if pcm:
                return pcm
            last = RuntimeError("empty audio")
        except Exception as error:  # retry any API or parsing failure
            last = error
    raise RuntimeError(f"TTS failed for {text[:40]!r}: {last}")


def to_pcm(data: bytes, mime_type: str) -> bytes:
    """Raw 16-bit mono PCM at RATE from a WAV response or a raw ``audio/L16;rate=...`` one."""
    if mime_type.startswith("audio/wav") or data[:4] == b"RIFF":
        with wave.open(io.BytesIO(data)) as wav:
            if (wav.getframerate(), wav.getnchannels(), wav.getsampwidth()) != (RATE, 1, 2):
                raise RuntimeError(f"unexpected WAV format: {wav.getparams()}")
            return wav.readframes(wav.getnframes())
    rate = re.search(r"rate=(\d+)", mime_type)
    if rate and int(rate.group(1)) != RATE:
        raise RuntimeError(f"unexpected sample rate: {mime_type}")
    return data


def silence(seconds: float) -> bytes:
    return b"\x00\x00" * int(RATE * seconds)


def main(sessions_path: str) -> None:
    sessions = json.loads(Path(sessions_path).read_text())
    client = genai.Client(
        vertexai=True, project=env_value("GOOGLE_CLOUD_PROJECT"), location="global"
    )
    lines = [(s["id"], m) for s in sessions for m in s["messages"]]
    with ThreadPoolExecutor(max_workers=6) as pool:
        audio = list(
            pool.map(
                lambda item: speak(client, item[1]["text"], item[1]["language"], item[1]["role"]),
                lines,
            )
        )
    by_message = {m["id"]: pcm for (_, m), pcm in zip(lines, audio, strict=True)}

    AUDIO_DIR.mkdir(parents=True, exist_ok=True)
    manifest: dict[str, dict] = {}
    for session in sessions:
        pcm = bytearray(silence(LEAD_SECONDS))
        segments = []
        for index, message in enumerate(session["messages"]):
            if index:
                pcm += silence(GAP_SECONDS)
            start = len(pcm) / 2 / RATE
            pcm += by_message[message["id"]]
            segments.append(
                {
                    "messageId": message["id"],
                    "start": round(start, 2),
                    "end": round(len(pcm) / 2 / RATE, 2),
                }
            )
        pcm += silence(LEAD_SECONDS)

        with tempfile.TemporaryDirectory() as tmp:
            wav_path = Path(tmp) / "conversation.wav"
            with wave.open(str(wav_path), "wb") as wav:
                wav.setnchannels(1)
                wav.setsampwidth(2)
                wav.setframerate(RATE)
                wav.writeframes(bytes(pcm))
            out = AUDIO_DIR / f"{session['id']}.m4a"
            subprocess.run(
                ["afconvert", "-f", "m4af", "-d", "aac", "-b", "64000", str(wav_path), str(out)],
                check=True,
            )
        manifest[session["id"]] = {
            "src": f"/audio/samples/{session['id']}.m4a",
            "duration": round(len(pcm) / 2 / RATE, 2),
            "segments": segments,
        }
        print(f"{session['id']}: {manifest[session['id']]['duration']}s -> {out.relative_to(ROOT)}")

    MANIFEST.write_text(json.dumps(manifest, indent=2, ensure_ascii=False) + "\n")
    print(f"manifest -> {MANIFEST.relative_to(ROOT)}")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        raise SystemExit("usage: generate_sample_audio.py SESSIONS_JSON")
    main(sys.argv[1])
