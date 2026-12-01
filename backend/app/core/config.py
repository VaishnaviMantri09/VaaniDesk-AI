"""Application configuration.

All settings are read from environment variables (and, for local development only,
from ``backend/.env``). On Cloud Run, values are injected as environment variables;
secrets are mounted from Secret Manager and should be typed as ``SecretStr``.
"""

from functools import lru_cache
from pathlib import Path
from typing import Annotated, Literal

from pydantic import field_validator
from pydantic_settings import BaseSettings, NoDecode, SettingsConfigDict

Environment = Literal["local", "test", "staging", "production"]
LogLevel = Literal["DEBUG", "INFO", "WARNING", "ERROR"]

BACKEND_DIR = Path(__file__).resolve().parents[2]


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=BACKEND_DIR / ".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    app_name: str = "VaaniDesk API"
    environment: Environment = "local"
    log_level: LogLevel = "INFO"

    # Comma-separated list in the environment, e.g. "http://localhost:3000,https://app.example.com"
    cors_allowed_origins: Annotated[list[str], NoDecode] = ["http://localhost:3000"]

    # Google Cloud project identity, shared by all upcoming GCP clients.
    google_cloud_project: str | None = None
    google_cloud_region: str = "us-central1"

    @field_validator("cors_allowed_origins", mode="before")
    @classmethod
    def _split_origins(cls, value: object) -> object:
        if isinstance(value, str):
            return [origin.strip() for origin in value.split(",") if origin.strip()]
        return value

    @property
    def is_deployed(self) -> bool:
        return self.environment in ("staging", "production")


@lru_cache
def get_settings() -> Settings:
    return Settings()
