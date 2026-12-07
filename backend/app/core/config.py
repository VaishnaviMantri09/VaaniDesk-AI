"""Application configuration.

All settings are read from environment variables (and, for local development only,
from ``backend/.env``). On Cloud Run, values are injected as environment variables;
secrets are mounted from Secret Manager and should be typed as ``SecretStr``.
"""

import ipaddress
from functools import lru_cache
from pathlib import Path
from typing import Annotated, Literal
from urllib.parse import urlsplit

from pydantic import Field, SecretStr, field_validator, model_validator
from pydantic_settings import BaseSettings, NoDecode, SettingsConfigDict

Environment = Literal["local", "test", "staging", "production"]
LogLevel = Literal["DEBUG", "INFO", "WARNING", "ERROR"]
LiveVoiceMode = Literal["offline", "gemini", "fake_audio"]

BACKEND_DIR = Path(__file__).resolve().parents[2]
DEFAULT_DEMO_STORE_PATH = BACKEND_DIR / ".demo-data" / "store.json"


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=BACKEND_DIR / ".env",
        env_file_encoding="utf-8",
        extra="ignore",
        # A bad value (e.g. a webhook URL with a token in it) is never echoed in the error.
        hide_input_in_errors=True,
    )

    app_name: str = "VaaniDesk API"
    environment: Environment = "local"
    log_level: LogLevel = "INFO"

    # Comma-separated list in the environment, e.g. "http://localhost:3000,https://app.example.com"
    cors_allowed_origins: Annotated[list[str], NoDecode] = ["http://localhost:3000"]

    # Google Cloud project identity, shared by all upcoming GCP clients.
    google_cloud_project: str | None = None
    google_cloud_region: str = "us-central1"

    # Live voice assistant (WS /api/v1/voice/live). Off by default: nothing listens until
    # LIVE_VOICE_ENABLED=true. "offline" drives the same tools with a local rule-based stand-in
    # for the model (typed input only, no audio, no network). "gemini" opens a real, billed
    # Gemini Live session on Vertex AI using Application Default Credentials (no API key).
    # "fake_audio" is for local testing of the browser's microphone and playback only: it takes
    # push-to-talk audio like Gemini mode but answers every turn with a fixed transcript and a
    # test chime (no model, no network). It is refused in staging and production.
    live_voice_enabled: bool = False
    live_voice_mode: LiveVoiceMode = "offline"
    live_voice_max_session_seconds: int = Field(default=600, ge=30, le=1800)
    # Cost caps: the most live sessions that may start in any rolling hour / 24 hours, counted
    # across every browser and saved in the demo store (so a restart or scale-to-zero does not
    # reset them). Unset (the default, for local development): no cap.
    live_voice_max_sessions_per_hour: int | None = Field(default=None, ge=1)
    live_voice_max_sessions_per_day: int | None = Field(default=None, ge=1)
    gemini_live_model: str = "gemini-3.8-live"
    # Region of the Gemini Live endpoint; empty means GOOGLE_CLOUD_REGION.
    gemini_live_location: str | None = None

    # Fictional sample dataset (customers, products, team members, dispatches, tickets) shown by
    # the frontend. On: the backend knows the same records, so creating a dispatch or ticket for a
    # sample customer, product or delivery member is accepted. Off: the backend starts with no
    # business records and only accepts ones people saved in the local demo store.
    sample_data_enabled: bool = True

    # Local demo data store (JSON file) for confirmed field updates, workflow runs and the
    # audit log. Its directory is created on first write, with a .gitignore that ignores it.
    demo_store_path: Path = DEFAULT_DEMO_STORE_PATH

    # Human handoff destination. Unset (the default): handoffs are saved in the local demo
    # store and nobody is contacted. Set: each confirmed handoff is POSTed once (no retries) to
    # this URL as JSON (reason and intent; no transcript). https only, except http to this
    # computer for testing. Secret: it may contain a token, so it is never logged or shown.
    handoff_webhook_url: SecretStr | None = None

    # Generic outbound webhook for dispatch and ticket events (not a named CRM/ERP connector).
    # Unset (the default): events are recorded as "not configured" and nothing is sent. Set:
    # each saved dispatch status change or new ticket is POSTed once as JSON; failures are
    # recorded and can be retried, and the record itself is always kept. Same URL rules as the
    # handoff webhook. INTEGRATION_WEBHOOK_SECRET (optional) signs each body with HMAC-SHA256
    # (X-VaaniDesk-Signature). Both are secrets: never logged or shown.
    integration_webhook_url: SecretStr | None = None
    integration_webhook_secret: SecretStr | None = None

    # Who may use the demo data routes and live voice. Locally (ENVIRONMENT local/test) they
    # answer this computer only and this is ignored. Deployed (staging/production) they answer
    # any computer that sends this passcode (X-VaaniDesk-Passcode header, or the live socket's
    # subprotocol), and nobody at all while it is unset. Secret: never logged or shown.
    demo_passcode: SecretStr | None = None
    # Open demo (deployed only): true lets any browser on an allowed origin in without the
    # passcode, so the passcode screen never appears. The Origin check and the live-session cost
    # caps still apply. Off by default.
    demo_open_access: bool = False

    @field_validator(
        "handoff_webhook_url",
        "integration_webhook_url",
        "integration_webhook_secret",
        "demo_passcode",
        "live_voice_max_sessions_per_hour",
        "live_voice_max_sessions_per_day",
        mode="before",
    )
    @classmethod
    def _blank_is_unset(cls, value: object) -> object:
        return None if isinstance(value, str) and not value.strip() else value

    @field_validator("handoff_webhook_url", "integration_webhook_url")
    @classmethod
    def _webhook_is_https(cls, value: SecretStr | None) -> SecretStr | None:
        if value is None:
            return None
        parts = urlsplit(value.get_secret_value().strip())
        host = parts.hostname or ""
        try:
            local = host == "localhost" or ipaddress.ip_address(host).is_loopback
        except ValueError:
            local = False
        if not host or not (parts.scheme == "https" or (parts.scheme == "http" and local)):
            # The message never repeats the value: it may contain a token.
            raise ValueError("Webhook URLs must be https:// (http:// only to this computer)")
        return SecretStr(value.get_secret_value().strip())

    @field_validator("demo_passcode")
    @classmethod
    def _passcode_is_trimmed(cls, value: SecretStr | None) -> SecretStr | None:
        # A secret saved with a trailing newline (echo ... | gcloud secrets create) still matches.
        return None if value is None else SecretStr(value.get_secret_value().strip())

    @field_validator("cors_allowed_origins", mode="before")
    @classmethod
    def _split_origins(cls, value: object) -> object:
        if isinstance(value, str):
            return [origin.strip() for origin in value.split(",") if origin.strip()]
        return value

    @model_validator(mode="after")
    def _fake_audio_is_local_only(self) -> "Settings":
        if self.live_voice_mode == "fake_audio" and self.is_deployed:
            raise ValueError(
                "LIVE_VOICE_MODE=fake_audio is for local testing only and is not allowed when "
                f"ENVIRONMENT={self.environment}."
            )
        return self

    @property
    def is_deployed(self) -> bool:
        return self.environment in ("staging", "production")

    @property
    def live_location(self) -> str:
        return self.gemini_live_location or self.google_cloud_region


@lru_cache
def get_settings() -> Settings:
    return Settings()
