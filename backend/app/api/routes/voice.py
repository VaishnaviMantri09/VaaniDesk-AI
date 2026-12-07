"""WS ``/api/v1/voice/live``: the live voice assistant. Off unless ``LIVE_VOICE_ENABLED=true``.

Checks, in order:
1. **Origin and access.** The browser's Origin must be in ``CORS_ALLOWED_ORIGINS`` (CORS does not
   cover WebSockets). Locally the connection must come from this computer (a loopback address);
   deployed, it must carry the demo passcode as a subprotocol (``vaanidesk`` plus
   ``passcode.<base64url>``, see ``app.api.deps``), and the client must not be over the
   wrong-passcode limit. Otherwise the handshake is refused (HTTP 403).
2. **Enabled.** With ``LIVE_VOICE_ENABLED`` off the socket is accepted only to say why
   (``error: disabled``), then closed with code 4403.
3. **Billing accepted.** In ``gemini`` mode the browser must have said, in the URL, that it
   accepts a billed session (``?accept_billing=gemini``, sent only by the page's "Start billed
   Gemini session" button). Without it the socket gets ``error: billing_not_accepted`` and close
   code 4402 *before* anything is sent to Gemini, so no other client (an old tab, a test script
   pointed at the wrong backend) can open a billed session by accident.
4. **Language.** ``?language=`` must be ``mr-IN``, ``hi-IN`` or ``en-IN`` (the page's language
   selector; missing means ``en-IN``). Anything else gets ``error: invalid_message`` and close
   code 4400, before a model opens. The model is opened for that reply language (for Gemini, in
   its system instruction) and the ``ready`` message reports it.
5. **One at a time.** A second session gets ``error: busy`` and close code 4409.
6. **Session caps.** In ``gemini`` mode with ``LIVE_VOICE_MAX_SESSIONS_PER_HOUR`` / ``_PER_DAY``
   set, a session past either cap gets ``error: limit_reached`` and close code 4429, before
   anything is sent to Gemini (``app.services.usage_limits``).

Then the model opens (``LIVE_VOICE_MODE``: ``offline`` stand-in, a billed ``gemini`` session, or
the ``fake_audio`` local audio test, which is refused outside local/test environments)
and ``LiveConversation`` runs until the browser ends it, the time limit
(``LIVE_VOICE_MAX_SESSION_SECONDS``) or the turn limit is reached, or the model closes.
Message formats are in ``app/schemas/live.py``.
"""

import asyncio
import logging
import secrets
from collections.abc import AsyncIterator, Callable
from contextlib import AbstractAsyncContextManager, asynccontextmanager, suppress
from typing import Annotated

from fastapi import APIRouter, Depends, WebSocket, WebSocketDisconnect
from starlette.websockets import WebSocketState

from app.api.deps import (
    LIVE_SUBPROTOCOL,
    SettingsDep,
    deployed_access,
    get_demo_store,
    passcode_attempts,
    passcode_from_subprotocols,
)
from app.api.deps import is_loopback as is_loopback  # re-exported: tests import it from here
from app.core.config import Settings
from app.schemas.live import (
    DEFAULT_LIVE_LANGUAGE,
    LIVE_LANGUAGES,
    ErrorCode,
    ErrorNotice,
    LiveLanguage,
)
from app.services.assistant_tools import AssistantToolbox
from app.services.demo_store import DemoStoreError, ist_now
from app.services.integrations import handoff_destination
from app.services.live.conversation import ClientFrame, LiveConversation
from app.services.live.fake_audio import FakeAudioModelSession
from app.services.live.model import ModelSession, ModelUnavailable
from app.services.live.offline import OfflineModelSession
from app.services.usage_limits import client_address, reserve_live_session
from app.services.webhooks import webhook_sender

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/voice", tags=["voice"])

CLOSE_BAD_REQUEST = 4400
CLOSE_BILLING_NOT_ACCEPTED = 4402
CLOSE_DISABLED = 4403
CLOSE_BUSY = 4409
CLOSE_LIMIT_REACHED = 4429
CLOSE_MODEL_UNAVAILABLE = 4503

ACCEPT_BILLING_PARAM = "accept_billing"
"""Query parameter by which the browser accepts a billed session; its value must be the mode."""

LANGUAGE_PARAM = "language"
"""Query parameter with the reply language the user chose on the page."""

ModelFactory = Callable[[Settings, LiveLanguage], AbstractAsyncContextManager[ModelSession]]


def requested_language(value: str | None) -> LiveLanguage | None:
    """The reply language named in the URL (the default when absent), or None if not supported."""
    if value is None or value == "":
        return DEFAULT_LIVE_LANGUAGE
    for language in LIVE_LANGUAGES:
        if value == language:
            return language
    return None


@asynccontextmanager
async def _open_model(settings: Settings, language: LiveLanguage) -> AsyncIterator[ModelSession]:
    # The offline stand-in and the local audio test reply with fixed English text; only Gemini
    # takes the language (in its system instruction).
    if settings.live_voice_mode == "offline":
        yield OfflineModelSession()
        return
    if settings.live_voice_mode == "fake_audio":
        # Local audio test: never touches Gemini. Settings refuse it outside local/test.
        if settings.is_deployed:
            raise ModelUnavailable("The local audio test mode is not available here.")
        yield FakeAudioModelSession()
        return
    from app.services.live.gemini import open_gemini_session

    async with open_gemini_session(settings, language) as session:
        yield session


def get_model_factory() -> ModelFactory:
    """Opens the model for a session. Tests override this with a scripted fake."""
    return _open_model


ModelFactoryDep = Annotated[ModelFactory, Depends(get_model_factory)]


@router.websocket("/live")
async def live_voice(
    websocket: WebSocket, settings: SettingsDep, open_model: ModelFactoryDep
) -> None:
    origin = websocket.headers.get("origin")
    host = websocket.client.host if websocket.client else None
    offered: list[str] = list(websocket.scope.get("subprotocols") or [])
    passcode = passcode_from_subprotocols(offered)
    if settings.is_deployed:
        client = client_address(settings, websocket.headers, host)
        access = deployed_access(settings, passcode_attempts(websocket.app), client, passcode)
    else:
        access = "granted" if is_loopback(host) else "refused"
    if origin not in settings.cors_allowed_origins or access != "granted":
        # Never log the passcode itself.
        logger.warning(
            "Live voice refused: origin %r, host %r, passcode %s (%s)",
            origin,
            host,
            "sent" if passcode is not None else "not sent",
            access,
        )
        await websocket.close(code=1008)
        return

    # A browser that offered subprotocols closes the socket unless one is chosen.
    await websocket.accept(subprotocol=LIVE_SUBPROTOCOL if LIVE_SUBPROTOCOL in offered else None)
    if not settings.live_voice_enabled:
        await _refuse(
            websocket,
            "disabled",
            "Live voice is turned off. Set LIVE_VOICE_ENABLED=true in backend/.env and restart.",
            CLOSE_DISABLED,
        )
        return
    if (
        settings.live_voice_mode == "gemini"
        and websocket.query_params.get(ACCEPT_BILLING_PARAM) != "gemini"
    ):
        logger.info("Live voice: Gemini session not started (billing not accepted by the browser)")
        await _refuse(
            websocket,
            "billing_not_accepted",
            "This backend is in Gemini mode, so a session is billed. Nothing was sent to "
            "Gemini. Start it with the page's billed-session button.",
            CLOSE_BILLING_NOT_ACCEPTED,
        )
        return
    language = requested_language(websocket.query_params.get(LANGUAGE_PARAM))
    if language is None:
        await _refuse(
            websocket,
            "invalid_message",
            "Choose Marathi, Hindi or English (language=mr-IN, hi-IN or en-IN).",
            CLOSE_BAD_REQUEST,
        )
        return
    state = websocket.app.state
    if getattr(state, "live_session_active", False):
        await _refuse(websocket, "busy", "Another live session is already running.", CLOSE_BUSY)
        return

    state.live_session_active = True  # no await since the check: nothing can slip in between
    try:
        store = get_demo_store(settings.demo_store_path)
        try:
            limit = await asyncio.to_thread(reserve_live_session, store, settings, ist_now())
        except DemoStoreError as exc:
            logger.error("Live voice refused: the session caps could not be checked: %s", exc)
            await _refuse(
                websocket,
                "model_unavailable",
                "The live session could not start right now. Try again in a moment.",
                CLOSE_MODEL_UNAVAILABLE,
            )
            return
        if limit is not None:
            logger.warning(
                "Live voice refused: %s cap of %d sessions reached", limit.period, limit.cap
            )
            await _refuse(websocket, "limit_reached", limit.message, CLOSE_LIMIT_REACHED)
            return
        session_id = f"LIVE-{secrets.token_hex(4).upper()}"
        toolbox = AssistantToolbox(
            store,
            session_id,
            mode=settings.live_voice_mode,
            handoff_destination=handoff_destination(settings),
            language=language,
            webhook_sender=webhook_sender(settings),
        )
        await asyncio.to_thread(
            toolbox.start, f"live voice session ({settings.live_voice_mode}, {language})"
        )
        try:
            async with open_model(settings, language) as model:
                conversation = LiveConversation(
                    model=model,
                    toolbox=toolbox,
                    browser=websocket,
                    mode=settings.live_voice_mode,
                    max_session_seconds=settings.live_voice_max_session_seconds,
                    language=language,
                )
                reason = await conversation.run(lambda: _receive(websocket))
                logger.info("Live session %s ended: %s", session_id, reason)
        except ModelUnavailable as exc:
            await asyncio.to_thread(toolbox.end, "model unavailable", "model_unavailable")
            await _refuse(websocket, "model_unavailable", str(exc), CLOSE_MODEL_UNAVAILABLE)
            return
        except WebSocketDisconnect:
            logger.info("Live session %s: browser disconnected", session_id)
            return
    finally:
        state.live_session_active = False
    await _close(websocket, 1000)


async def _receive(websocket: WebSocket) -> ClientFrame:
    message = await websocket.receive()
    if message["type"] == "websocket.disconnect":
        return None
    data = message.get("bytes")
    if data is not None:
        return bytes(data)
    text = message.get("text")
    return str(text) if text is not None else ""


async def _refuse(websocket: WebSocket, code: ErrorCode, message: str, close_code: int) -> None:
    try:
        await websocket.send_json(ErrorNotice(code=code, message=message).model_dump(mode="json"))
    except (WebSocketDisconnect, RuntimeError):
        return
    await _close(websocket, close_code)


async def _close(websocket: WebSocket, code: int) -> None:
    if websocket.application_state == WebSocketState.CONNECTED:
        with suppress(WebSocketDisconnect, RuntimeError):
            await websocket.close(code=code)
