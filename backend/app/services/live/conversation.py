"""One live conversation: browser frames in, model events out, tools run through the toolbox.

``LiveConversation.run`` drives three loops until one of them ends the session:

- **Browser input.** Typed text, push-to-talk audio, the Confirm/Cancel buttons and "end".
  Every frame is size-checked and validated; a bad frame gets an ``error`` message, not a crash.
- **Model output.** Transcripts and audio are forwarded (and logged in the toolbox's session
  log). Tool calls are queued for the tools loop, so this loop keeps reading while a tool runs.
- **Tools.** Runs queued tool calls through the toolbox (never in the model), one batch at a
  time, and sends the results back. Before ``confirm_pending_action`` judges a *spoken* reply,
  it lets that turn's transcription arrive (``_settle_reply``): Gemini can ask to confirm before
  the transcription of the user's "yes" reaches us, and judging an empty reply would wrongly
  answer ``not_confirmed``. The rule itself is unchanged: only the user's own clear yes executes.
- **Housekeeping.** Expires the pending action when its time is up.

Toolbox calls run in a worker thread so file I/O never blocks the event loop; one lock keeps them
(and transcript updates) one at a time, since the toolbox is not thread-safe. A toolbox call is
shielded from cancellation, so a session that ends mid-call waits for it instead of running
``end`` alongside it.

Each completed model turn logs one line of counts (audio sent and received, transcript lengths,
tool calls, time to the first output, and notes on anything the model sent that the app does
not act on), never words: enough to tell "Gemini heard nothing" from "Gemini skipped the tool"
from "Gemini asked for a tool in a shape the app does not run". Each tool call also logs its
name, outcome and duration, never its arguments.

The session also ends at the time limit or the turn limit. Whatever ends it, a pending action
is cancelled, never executed, and the browser gets an ``ended`` message.

The browser's confirmation card follows the toolbox: ``pending_action`` when an action awaits a
yes, ``action_resolved`` when it is executed, cancelled, expired or replaced.
"""

import asyncio
import json
import logging
from collections import Counter
from collections.abc import Awaitable, Callable
from contextlib import suppress
from dataclasses import dataclass, field
from typing import Protocol, TypeVar

from pydantic import BaseModel, TypeAdapter, ValidationError

from app.schemas.actions import (
    ActionCancelled,
    ActionExecuted,
    ActionExpired,
    ActionFailed,
    ProposalRejected,
)
from app.schemas.live import (
    DEFAULT_LIVE_LANGUAGE,
    MAX_AUDIO_FRAME_BYTES,
    MAX_AUDIO_SECONDS_PER_TURN,
    MAX_CONTROL_FRAME_BYTES,
    MAX_USER_TURNS,
    ActionResolved,
    AudioEnd,
    AudioStart,
    CancelAction,
    ClientMessage,
    ConfirmAction,
    Ended,
    EndReason,
    EndSession,
    ErrorCode,
    ErrorNotice,
    LiveLanguage,
    LiveMode,
    PendingActionCard,
    PlaybackInterrupted,
    Ready,
    RequestHandoff,
    TextInput,
    ToolActivity,
    Transcript,
    TurnDone,
)
from app.services.assistant_tools import CONFIRM_PENDING_ACTION_TOOL, AssistantToolbox
from app.services.inventory import CHECK_PRODUCT_STOCK_TOOL
from app.services.live.model import (
    INPUT_AUDIO_RATE,
    OUTPUT_AUDIO_RATE,
    AssistantAudio,
    AssistantTranscript,
    Interrupted,
    ModelClosed,
    ModelNote,
    ModelSession,
    ModelUnavailable,
    ToolCallResult,
    ToolCalls,
    TurnComplete,
    UserTranscript,
)

logger = logging.getLogger(__name__)

ClientFrame = str | bytes | None
"""A browser frame: JSON text, audio bytes, or ``None`` once the browser has disconnected."""

EXPIRY_CHECK_SECONDS = 1.0

TRANSCRIPT_WAIT_SECONDS = 2.5
"""Longest wait for a spoken reply's transcription before ``confirm_pending_action`` judges it."""

TRANSCRIPT_SETTLE_SECONDS = 0.6
"""Once some of the reply is transcribed, this long with no new chunk counts as complete."""

T = TypeVar("T")

_MAX_AUDIO_BYTES_PER_TURN = MAX_AUDIO_SECONDS_PER_TURN * INPUT_AUDIO_RATE * 2
_CLIENT_MESSAGE: TypeAdapter[ClientMessage] = TypeAdapter(ClientMessage)

Resolution = ActionExecuted | ActionCancelled | ActionExpired | ActionFailed


class BrowserChannel(Protocol):
    async def send_json(self, data: dict[str, object]) -> None: ...

    async def send_bytes(self, data: bytes) -> None: ...


@dataclass
class _TurnStats:
    """Counts for the backend's one log line per model turn (never any words)."""

    audio_in: int = 0
    heard_chars: int = 0
    audio_out: int = 0
    reply_chars: int = 0
    tools: list[str] = field(default_factory=list)
    notes: Counter[str] = field(default_factory=Counter)
    sent_at: float | None = None
    """When the user's turn was handed to the model (push-to-talk released, or text sent)."""
    first_output_after: float | None = None
    """Seconds from ``sent_at`` to the model's first reply, tool call or note."""


class _SessionOver(Exception):
    """Ends the conversation with ``reason`` (control flow, not an error)."""

    def __init__(self, reason: EndReason) -> None:
        super().__init__(reason)
        self.reason = reason


class LiveConversation:
    def __init__(
        self,
        *,
        model: ModelSession,
        toolbox: AssistantToolbox,
        browser: BrowserChannel,
        mode: LiveMode,
        max_session_seconds: float,
        language: LiveLanguage = DEFAULT_LIVE_LANGUAGE,
    ) -> None:
        self._model = model
        self._toolbox = toolbox
        self._browser = browser
        self._mode = mode
        # Only reported to the browser here; the model was opened with it (its instructions).
        self._language = language
        self._max_seconds = max_session_seconds
        self._tools_lock = asyncio.Lock()
        self._tool_queue: asyncio.Queue[ToolCalls] = asyncio.Queue()
        self._inflight: set[asyncio.Task[object]] = set()
        self._shown_action_id: str | None = None
        self._audio_open = False
        self._audio_bytes = 0
        self._turns = 0
        # The latest push-to-talk turn's transcription, for _settle_reply.
        self._spoken_turn = 0
        self._heard_finished = False
        self._last_heard_at: float | None = None
        self._heard = asyncio.Event()
        self._stats = _TurnStats()

    async def run(self, receive: Callable[[], Awaitable[ClientFrame]]) -> EndReason:
        """Runs the conversation to its end and returns why it ended.

        However it ends, the toolbox is closed (a pending action is cancelled, never executed)
        and the browser is told why, if it is still there.
        """
        reason: EndReason = "client_disconnected"
        try:
            await self._send(
                Ready(
                    session_id=self._toolbox.session_id,
                    mode=self._mode,
                    language=self._language,
                    accepts=sorted(self._model.accepts),
                    max_session_seconds=round(self._max_seconds),
                    input_sample_rate=INPUT_AUDIO_RATE,
                    output_sample_rate=OUTPUT_AUDIO_RATE,
                )
            )
            reason = await self._converse(receive)
        finally:
            async with self._tools_lock:
                cancelled = await asyncio.to_thread(
                    self._toolbox.end, f"session ended: {reason}", reason
                )
            with suppress(Exception):
                if cancelled is not None:
                    await self._sync_card(cancelled)
                await self._send(Ended(reason=reason))
        return reason

    async def _converse(self, receive: Callable[[], Awaitable[ClientFrame]]) -> EndReason:
        tasks = [
            asyncio.create_task(self._browser_loop(receive), name="live-browser"),
            asyncio.create_task(self._model_loop(), name="live-model"),
            asyncio.create_task(self._tools_loop(), name="live-tools"),
            asyncio.create_task(self._expiry_loop(), name="live-expiry"),
        ]
        reason: EndReason = "time_limit"
        try:
            done, _ = await asyncio.wait(
                tasks, timeout=self._max_seconds, return_when=asyncio.FIRST_COMPLETED
            )
            for task in done:
                reason = self._reason_from(task)
                break
        finally:
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
        return reason

    # --- Browser input ---

    async def _browser_loop(self, receive: Callable[[], Awaitable[ClientFrame]]) -> None:
        while True:
            frame = await receive()
            if frame is None:
                raise _SessionOver("client_disconnected")
            if isinstance(frame, bytes):
                await self._on_audio(frame)
            else:
                await self._on_control(frame)

    async def _on_control(self, frame: str) -> None:
        if len(frame.encode("utf-8")) > MAX_CONTROL_FRAME_BYTES:
            await self._error("frame_too_large", "That message is too large.")
            return
        try:
            message = _CLIENT_MESSAGE.validate_python(json.loads(frame))
        except (json.JSONDecodeError, ValidationError):
            await self._error("invalid_message", "That message was not understood.")
            return

        if isinstance(message, TextInput):
            await self._on_text(message.text)
        elif isinstance(message, AudioStart):
            await self._on_audio_start()
        elif isinstance(message, AudioEnd):
            await self._on_audio_end()
        elif isinstance(message, ConfirmAction):
            await self._on_button(message.action_id, confirm=True)
        elif isinstance(message, CancelAction):
            await self._on_button(message.action_id, confirm=False)
        elif isinstance(message, RequestHandoff):
            await self._on_handoff_button()
        elif isinstance(message, EndSession):
            raise _SessionOver("client_ended")

    async def _on_text(self, text: str) -> None:
        if "text" not in self._model.accepts:
            await self._error("text_not_supported", "This session takes spoken input only.")
            return
        if self._audio_open:
            await self._on_audio_end()
        self._count_turn()
        async with self._tools_lock:
            self._toolbox.begin_user_turn(spoken=False)
            self._toolbox.add_user_transcript(text)
        self._stats = _TurnStats(heard_chars=len(text), sent_at=self._now())
        await self._send(Transcript(role="user", text=text))
        await self._model.send_text(text)

    async def _on_audio_start(self) -> None:
        if "audio" not in self._model.accepts:
            await self._error(
                "audio_not_supported", "Offline mode takes typed messages only, not speech."
            )
            return
        if self._audio_open:
            return
        self._count_turn()
        async with self._tools_lock:
            self._toolbox.begin_user_turn(spoken=True)
            self._spoken_turn = self._toolbox.turn
        self._heard_finished = False
        self._last_heard_at = None
        self._stats = _TurnStats()
        self._audio_open = True
        self._audio_bytes = 0
        await self._model.start_audio()

    async def _on_audio(self, chunk: bytes) -> None:
        if not self._audio_open:
            await self._error("audio_outside_turn", "Audio is accepted only while talking.")
            return
        if len(chunk) > MAX_AUDIO_FRAME_BYTES or len(chunk) % 2:
            await self._error("frame_too_large", "Audio frames must be whole 16-bit samples.")
            return
        self._audio_bytes += len(chunk)
        if self._audio_bytes > _MAX_AUDIO_BYTES_PER_TURN:
            await self._error(
                "audio_too_long",
                f"A turn can be at most {MAX_AUDIO_SECONDS_PER_TURN} seconds; it was ended.",
            )
            await self._on_audio_end()
            return
        self._toolbox.log.audio_in(len(chunk))
        self._stats.audio_in += len(chunk)
        await self._model.send_audio(chunk)

    async def _on_audio_end(self) -> None:
        if not self._audio_open:
            return
        self._audio_open = False
        self._stats.sent_at = self._now()
        await self._model.end_audio()

    async def _on_button(self, action_id: str, *, confirm: bool) -> None:
        result: BaseModel
        if confirm:
            result = await self._locked(self._toolbox.confirm_from_button, action_id)
        else:
            result = await self._locked(self._toolbox.cancel_from_button, action_id)
        if not isinstance(result, Resolution):
            await self._error("action_not_pending", "That action is no longer awaiting a reply.")
            return
        await self._sync_card(result)
        button = "Confirm" if confirm else "Cancel"
        await self._notify_model(
            f"The user pressed {button} on the screen for action {action_id}. "
            f"Result: {result.model_dump_json()}"
        )

    async def _on_handoff_button(self) -> None:
        """Proposes a handoff and shows its card. The model is not told until it is resolved."""
        result = await self._locked(self._toolbox.propose_handoff_from_button)
        if isinstance(result, ProposalRejected):
            await self._error("handoff_refused", " ".join(result.reasons))
            return
        await self._sync_card(None)

    def _count_turn(self) -> None:
        self._turns += 1
        if self._turns > MAX_USER_TURNS:
            raise _SessionOver("turn_limit")

    # --- Model output ---

    async def _model_loop(self) -> None:
        async for event in self._model.events():
            if not isinstance(event, UserTranscript | TurnComplete):
                self._mark_first_output()
            if isinstance(event, UserTranscript):
                await self._on_heard(event)
            elif isinstance(event, AssistantTranscript):
                async with self._tools_lock:
                    self._toolbox.add_assistant_transcript(event.text)
                self._stats.reply_chars += len(event.text)
                await self._send(Transcript(role="assistant", text=event.text))
            elif isinstance(event, AssistantAudio):
                self._toolbox.log.audio_out(len(event.pcm16))
                self._stats.audio_out += len(event.pcm16)
                await self._browser.send_bytes(event.pcm16)
            elif isinstance(event, ToolCalls):
                self._tool_queue.put_nowait(event)
            elif isinstance(event, TurnComplete):
                self._toolbox.log.model_turn_complete()
                self._log_turn()
                await self._send(TurnDone())
            elif isinstance(event, Interrupted):
                await self._send(PlaybackInterrupted())
            elif isinstance(event, ModelNote):
                key = f"{event.kind}:{event.detail}" if event.detail else event.kind
                self._stats.notes[key] += 1
                self._toolbox.log.note(event.kind, event.detail)
            elif isinstance(event, ModelClosed):
                logger.info("Model closed the session: %s", event.reason)
                raise _SessionOver("model_closed")
        raise _SessionOver("model_closed")

    async def _on_heard(self, event: UserTranscript) -> None:
        if event.text:
            async with self._tools_lock:
                self._toolbox.add_user_transcript(event.text)
            self._stats.heard_chars += len(event.text)
            self._last_heard_at = asyncio.get_running_loop().time()
        if event.finished:
            self._heard_finished = True
        self._heard.set()
        if event.text:
            await self._send(Transcript(role="user", text=event.text))

    async def _tools_loop(self) -> None:
        while True:
            await self._run_tools(await self._tool_queue.get())

    async def _run_tools(self, event: ToolCalls) -> None:
        results: list[ToolCallResult] = []
        for call in event.calls:
            if call.name == CONFIRM_PENDING_ACTION_TOOL:
                await self._settle_reply(call.arguments.get("action_id"))
            started = self._now()
            result = await self._locked(self._toolbox.call_tool, call.name, call.arguments)
            outcome = str(result.get("outcome"))
            # Name, outcome (incl. invalid_input from validation) and timing: never arguments.
            logger.info(
                "Tool %s -> %s in %.0f ms", call.name, outcome, (self._now() - started) * 1000
            )
            self._stats.tools.append(f"{call.name}={outcome}")
            shown = result if call.name == CHECK_PRODUCT_STOCK_TOOL else None
            await self._send(ToolActivity(name=call.name, outcome=outcome, result=shown))
            await self._sync_card(result)
            results.append(ToolCallResult(call_id=call.call_id, name=call.name, result=result))
        await self._model.send_tool_results(results)
        logger.info("Sent %d tool result(s) back to the model", len(results))

    async def _settle_reply(self, action_id: object) -> None:
        """Lets the transcription of the user's spoken reply to a read-back arrive, so that
        ``confirm_pending_action`` judges what they said rather than an empty turn.

        Waits only when the reply is a push-to-talk turn whose transcription is not finished,
        until Gemini marks it finished, no new chunk has come for ``TRANSCRIPT_SETTLE_SECONDS``,
        or ``TRANSCRIPT_WAIT_SECONDS`` have passed. It never decides anything itself.
        """
        if not isinstance(action_id, str) or self._spoken_turn != self._toolbox.turn:
            return
        if not self._toolbox.awaits_reply_to(action_id):
            return
        loop = asyncio.get_running_loop()
        started = loop.time()
        deadline = started + TRANSCRIPT_WAIT_SECONDS
        while not self._heard_finished:
            now = loop.time()
            last = self._last_heard_at
            if now >= deadline or (last is not None and now - last >= TRANSCRIPT_SETTLE_SECONDS):
                break
            self._heard.clear()
            with suppress(TimeoutError):
                await asyncio.wait_for(
                    self._heard.wait(), timeout=min(deadline - now, TRANSCRIPT_SETTLE_SECONDS)
                )
        waited = loop.time() - started
        if waited > 0.05:
            logger.info(
                "Waited %.2f s for the spoken reply's transcription before judging it "
                "(finished=%s)",
                waited,
                self._heard_finished,
            )

    def _mark_first_output(self) -> None:
        s = self._stats
        if s.sent_at is not None and s.first_output_after is None:
            s.first_output_after = self._now() - s.sent_at

    def _log_turn(self) -> None:
        """One line per model turn, counts and names only. ``heard 0 chars`` means no
        transcription of the user arrived; ``notes`` lists what the model sent that the app
        does not act on (e.g. ``function_call_part:check_product_stock``)."""
        s = self._stats
        first = f"{s.first_output_after:.1f} s" if s.first_output_after is not None else "n/a"
        logger.info(
            "Turn %d done: sent %.1f s of audio, heard %d chars, tools [%s], reply %.1f s of "
            "audio and %d chars, first output after %s, notes [%s]",
            self._toolbox.turn,
            s.audio_in / (INPUT_AUDIO_RATE * 2),
            s.heard_chars,
            ", ".join(s.tools) or "none",
            s.audio_out / (OUTPUT_AUDIO_RATE * 2),
            s.reply_chars,
            first,
            ", ".join(f"{k} x{n}" for k, n in sorted(s.notes.items())) or "none",
        )
        self._stats = _TurnStats()

    @staticmethod
    def _now() -> float:
        return asyncio.get_running_loop().time()

    # --- Housekeeping ---

    async def _expiry_loop(self) -> None:
        while True:
            await asyncio.sleep(EXPIRY_CHECK_SECONDS)
            expired = await self._locked(self._toolbox.expire_if_due)
            if expired is not None:
                await self._sync_card(expired)
                await self._notify_model(
                    f"Action {expired.action_id} expired without a confirmation. Nothing was "
                    "written; propose it again if the user still wants it."
                )

    # --- Helpers ---

    async def _locked(self, fn: Callable[..., T], *args: object) -> T:
        """Runs a toolbox call in a worker thread, under the lock, shielded from cancellation:
        if the session ends meanwhile, the call still finishes (and keeps the lock) before
        ``run`` closes the toolbox."""

        async def call() -> T:
            async with self._tools_lock:
                return await asyncio.to_thread(fn, *args)

        task: asyncio.Task[T] = asyncio.ensure_future(call())
        self._inflight.add(task)
        task.add_done_callback(self._inflight.discard)
        return await asyncio.shield(task)

    async def _notify_model(self, text: str) -> None:
        """Tells the model about a button press or expiry. Best effort: what happened is already
        saved and shown, so a refused notice is logged rather than ending the session."""
        try:
            await self._model.send_notice(text)
        except ModelUnavailable:
            raise
        except Exception as exc:
            logger.warning("Notice not delivered to the model: %s", type(exc).__name__)

    async def _sync_card(self, resolution: BaseModel | dict[str, object] | None) -> None:
        """Brings the browser's confirmation card in line with the toolbox."""
        data = resolution.model_dump(mode="json") if isinstance(resolution, BaseModel) else None
        if isinstance(resolution, dict):
            data = resolution
        pending = self._toolbox.pending
        shown = self._shown_action_id
        if shown is not None and (pending is None or pending.action_id != shown):
            ours = data is not None and data.get("action_id") == shown
            await self._send(
                ActionResolved(
                    action_id=shown,
                    outcome=str(data.get("outcome")) if ours and data else "superseded",
                    result=data if ours else None,
                )
            )
        if pending is not None and pending.action_id != shown:
            await self._send(PendingActionCard(action=pending.view()))
        self._shown_action_id = pending.action_id if pending else None

    async def _error(self, code: ErrorCode, message: str) -> None:
        await self._send(ErrorNotice(code=code, message=message))

    async def _send(self, message: BaseModel) -> None:
        await self._browser.send_json(message.model_dump(mode="json"))

    @staticmethod
    def _reason_from(task: "asyncio.Task[None]") -> EndReason:
        exc = task.exception()
        if isinstance(exc, _SessionOver):
            return exc.reason
        if isinstance(exc, ModelUnavailable):
            logger.error("Model failed: %s", exc)
            return "model_error"
        if exc is not None:
            logger.error("Live session task %s failed", task.get_name(), exc_info=exc)
            return "model_error" if task.get_name() == "live-model" else "client_disconnected"
        return "model_closed" if task.get_name() == "live-model" else "client_disconnected"
