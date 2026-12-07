import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app import __version__
from app.api.router import api_router
from app.api.routes.health import liveness_router
from app.core.config import Settings, get_settings
from app.core.logging import configure_logging
from app.services.reference_data import install
from app.services.sample_reference import SAMPLE_REFERENCE_DATA

logger = logging.getLogger(__name__)


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or get_settings()
    configure_logging(settings.log_level, json_output=settings.is_deployed)
    if settings.sample_data_enabled:
        # The frontend offers the sample customers, products and team members, so the backend
        # must know them too (otherwise every new dispatch or ticket is rejected).
        install(SAMPLE_REFERENCE_DATA)

    @asynccontextmanager
    async def lifespan(_: FastAPI) -> AsyncIterator[None]:
        logger.info("Starting %s v%s (%s)", settings.app_name, __version__, settings.environment)
        if settings.is_deployed and settings.demo_open_access:
            logger.warning("DEMO_OPEN_ACCESS is on: no passcode is needed to use the demo.")
        elif settings.is_deployed and settings.demo_passcode is None:
            logger.warning(
                "DEMO_PASSCODE is not set: the demo data routes and live voice refuse everyone."
            )
        yield
        logger.info("Shutting down %s", settings.app_name)

    docs_enabled = settings.environment != "production"
    app = FastAPI(
        title=settings.app_name,
        version=__version__,
        lifespan=lifespan,
        docs_url="/docs" if docs_enabled else None,
        redoc_url=None,
        openapi_url="/openapi.json" if docs_enabled else None,
    )

    # Note: CORS applies to HTTP only. WebSocket endpoints validate the Origin header
    # themselves (see app/api/routes/voice.py).
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_allowed_origins,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    app.include_router(liveness_router)
    app.include_router(api_router)
    return app


app = create_app()
