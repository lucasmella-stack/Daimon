"""Sesión en vivo de Hablationx: el bucle que mira, escucha, decide y actúa sin esperar al turno.

Diferencias con el agente de computadora anterior (una captura por paso, un JSON por paso):
- La captura corre continua en su propia tarea; el modelo siempre recibe el fotograma MÁS
  NUEVO (los viejos se descartan en vez de encolarse) mientras los gestos se ejecutan.
- El modelo responde en streaming: cada llamada a herramienta se ejecuta apenas está completa,
  en paralelo con lo que el modelo siga diciendo; el siguiente turno ve la pantalla ya cambiada.
- La persona puede hablar o escribir en cualquier momento; una instrucción nueva cancela el
  turno en curso y se atiende con prioridad (mando del usuario primero).
- Antes de lo sensible se pide confirmación en vivo; cada gesto queda en el ledger de evidencia.
- Todo sale por un bus de eventos (SSE) y las métricas quedan expuestas para medir latencia.
"""

from __future__ import annotations

import asyncio
import contextlib
import inspect
import json
import logging
import time
import uuid
from collections.abc import Awaitable, Callable
from typing import Any

from ..computer_policy import level_from
from .apps import SITE_NAMES, AppLauncher, Search, open_request, search_parts
from .audio import StreamingEar, Transcriber
from .capture import ScreenSource
from .evidence import EvidenceLedger
from .input import ACTION_SPEEDS, ActionPlayer, HablationxHands
from .marks import marks_text
from .model import ModelClient, StreamingClient, validate_tool_arguments
from .overlay import LOST as OVERLAY_LOST
from .overlay import OverlayHandle, close_overlay, send_overlay
from .phrases import confirm_answer, is_likely_hallucination, is_stop_phrase
from .policy import HablationxPolicy
from .protocol import (
    ACTING_TOOLS,
    SYSTEM_PROMPT,
    TOOLS,
    Frame,
    ModelMessage,
    StreamDone,
    TextDelta,
    ToolCallDone,
    describe_action,
    parse_tool_arguments,
)
from .support import (
    ALLOWED_MODEL_SPEEDS,
    EventBus,
    Metrics,
    SessionConfig,
    TurnState,
    UserInput,
)

logger = logging.getLogger("daimon-host.hablationx")

#: Lo máximo que espera el cierre a cada pieza (tareas, fuente, oído, overlay) antes de seguir sin ella.
CLEANUP_STEP_TIMEOUT_S = 5.0
# Cuánto silencio cierra lo que se dijo. Para un pedido, 1,2 s: con 0,65 una pausa para pensar partía el pedido
# por la mitad (19/12). Mientras Daimon trabaja lo que se dice es «cortá», y ahí la pausa corta lo hace llegar antes.
REQUEST_SILENCE_S = 1.2
BUSY_SILENCE_S = 0.65

# «Cortá» cierra Hablationx (pedido de Lucas, 17/12); qué corta y qué no, en `phrases.py`.


# Herramientas que no tocan la pantalla: un turno sólo con éstas no necesita volver a mirarla.
SCREEN_NEUTRAL_TOOLS = frozenset({"say", "annotate"})

#: Lo que se le dice al modelo cuando su gesto no cambió nada: sin esto, con la pantalla quieta tras «Guardar»,
#: volvía a apretar 16 veces seguidas (18/12).
UNCHANGED_SCREEN = (
    "La pantalla no cambió con lo que hiciste. Si con eso alcanzaba (por ejemplo, guardar), terminá con "
    "done(summary); si no, probá otra cosa: no repitas el mismo gesto."
)


#: Cuántos gestos repetidos se le frenan al modelo antes de dar el pedido por hecho.
MAX_REFUSED_REPEATS = 2
GAVE_UP_REPEATING = "Ya lo hice y la pantalla no cambió: lo doy por hecho. Si no quedó, decime qué ves."


def _gesture_signature(name: str, args: dict[str, Any]) -> str:
    """El mismo gesto en el mismo lugar (a 8 píxeles), para no repetirlo con la pantalla quieta."""
    rounded = {key: (round(value / 8) if isinstance(value, (int, float)) else value) for key, value in args.items()}
    return f"{name}:{sorted(rounded.items(), key=lambda item: item[0])}"


def _usable_arguments(call: ToolCallDone, said_so_far: str) -> str:
    """Los argumentos que se ejecutan y vuelven al historial, siempre un objeto JSON.

    Hay modelos (Muse Ember, 17/12) que a veces mandan la herramienta sin argumentos: el `say` vacío dejaba
    el globo en blanco aunque la respuesta estaba en su texto, y reenviar `""` hacía que el proveedor
    contestara 400 en la vuelta siguiente.
    """
    args = parse_tool_arguments(call.arguments)
    if call.name == "say" and not str(args.get("text") or "").strip() and said_so_far.strip():
        return json.dumps({**args, "text": said_so_far.strip()}, ensure_ascii=False)
    return call.arguments if _is_json_object(call.arguments) else json.dumps(args, ensure_ascii=False)


def _is_json_object(raw: str) -> bool:
    try:
        return isinstance(json.loads(raw), dict)
    except (TypeError, ValueError):
        return False


#: Lo que tarda un gesto en verse en la captura: medido en el escritorio del autor, 0,12–0,22 s (17/12).
SETTLE_MIN_S = 0.3
#: Después de estas herramientas la vuelta siguiente lleva la imagen en vez de la pantalla en números.
IMAGE_AFTER_TOOLS = frozenset({"look", "open"})

#: Lo que dice Daimon cuando el modelo no contesta dos veces seguidas.
MUTE_MESSAGE = "Me trabé pensando y no me salió nada. ¿Me lo repetís?"


class HablationxSession:
    """Una sesión live completa (ojos + oído + modelo + manos + overlay + eventos)."""

    def __init__(
        self,
        *,
        config: SessionConfig | None = None,
        model: ModelClient,
        source: ScreenSource,
        hands: HablationxHands,
        overlay: OverlayHandle | None = None,
        policy: HablationxPolicy | None = None,
        ledger: EvidenceLedger | None = None,
        transcriber: Transcriber | None = None,
        speak: Callable[[str], Any] | None = None,
        clock: Callable[[], float] = time.monotonic,
        wall_clock: Callable[[], float] = time.time,
        sleep: Callable[[float], Any] = asyncio.sleep,
        session_id: str | None = None,
        snapshot_provider: Any | None = None,
        apps: AppLauncher | None = None,
    ) -> None:
        self.id = session_id or f"sky_{uuid.uuid4().hex[:12]}"
        self.config = config or SessionConfig()
        self.config.action_speed = self.config.action_speed if self.config.action_speed in ACTION_SPEEDS else "balanced"
        if self.config.model_speed not in ALLOWED_MODEL_SPEEDS:
            self.config.model_speed = "default"
        if policy is None:
            self.config.level = level_from(self.config.level)
        else:
            self.config.level = policy.level
        self.model = StreamingClient(model)
        self.source = source
        self.hands = hands
        self.overlay = overlay
        self.ledger = ledger or EvidenceLedger()
        self._clock = clock
        self._wall = wall_clock
        self._sleep = sleep
        self.events = EventBus()
        self._inbox: asyncio.Queue[UserInput] = asyncio.Queue()
        self._worker: asyncio.Task[Any] | None = None
        self._perception: asyncio.Task[Any] | None = None
        self._turn: asyncio.Task[Any] | None = None
        self._intro: asyncio.Task[Any] | None = None
        self._loop: asyncio.AbstractEventLoop | None = None
        self._guard_up = False
        listen = getattr(overlay, "set_input_listener", None)
        if callable(listen):
            listen(self.on_user_input)
        self._stop_task: asyncio.Task[Any] | None = None
        self._state_tasks: set[asyncio.Task[Any]] = set()
        self._stopped = False
        self._closed = False
        self._latest_frame: Frame | None = None
        # Los gestos de este pedido y la pantalla sobre la que se hizo cada uno: repetir uno igual sobre la misma
        # pantalla no se hace (con la pantalla quieta, el modelo alternaba otro clic y volvía a «Guardar»).
        self._gestures: set[tuple[str, str]] = set()
        self._refused_repeats = 0
        self._frame_event = asyncio.Event()
        self._history: list[ModelMessage] = []
        self._pending_confirms: dict[str, asyncio.Future[bool]] = {}
        self._latest_confirm: str | None = None
        self._state = "idle"
        self._metrics = Metrics()
        self._last_source_error_at = 0.0
        self._model_busy = False
        if policy is None:
            self._policy = HablationxPolicy(self.config.level, snapshot_provider=snapshot_provider)  # type: ignore[arg-type]
        else:
            self._policy = policy
            self.config.level = policy.level
        self.player = ActionPlayer(
            hands,
            overlay=overlay,
            policy=self._policy,
            emit=self._emit,
            confirm=self._confirm,
            speak=speak,
            ledger=self.ledger,
            apps=apps,
            action_speed=self.config.action_speed,
            accent=self.config.accent,
            sleep=self._sleep_async,
            clock=self._wall,
            monotonic=self._clock,
        )
        self.ear = StreamingEar(
            transcriber,
            emit=self._on_ear_event,
            sample_rate=16000,
            # Nadie muestra los parciales y le costaban a Whisper una cola que tapaba la frase final (17/12).
            partial_interval_s=None,
            silence_s=REQUEST_SILENCE_S,
            clock=self._clock,
        )

    # --- ciclo de vida -------------------------------------------------------------------

    def start(self) -> None:
        if self._worker is not None:
            return
        self._perception = asyncio.create_task(self._perceive_loop(), name=f"hablationx-perceive-{self.id}")
        self._worker = asyncio.create_task(self._worker_loop(), name=f"hablationx-worker-{self.id}")
        self._loop = asyncio.get_running_loop()
        self._intro = asyncio.create_task(self._show_cursor_at_center(), name=f"hablationx-cursor-{self.id}")
        self._set_state("listening")

    async def _show_cursor_at_center(self) -> None:
        """Al abrir, el cursor de Daimon aparece en el centro de la primera pantalla: ya está acá."""
        frame = await self._wait_frame(timeout=10.0)
        shot = frame.primary if frame is not None else None
        if shot is None or self._stopped:
            return
        await self.player.show_cursor((shot.x + shot.w // 2, shot.y + shot.h // 2))

    def on_user_input(self, kind: str) -> None:
        """La persona movió el mouse o hizo clic: toma el control y Hablationx se cierra.

        Lo llama el hilo que lee el overlay; se pasa al loop de la sesión.
        """
        loop = self._loop
        if loop is None or self._stopped:
            return
        if kind == OVERLAY_LOST:
            # Sin la capa no hay cursor ni guardia: mover el mouse ya no cortaría. Mejor cerrar y que se vea.
            logger.warning("hablationx %s: se perdió la capa del cursor; cierro", self.id)
            loop.call_soon_threadsafe(self.stop, "overlay")
            return
        logger.info("hablationx %s: la persona tomó el mouse (%s); cierro", self.id, kind)
        loop.call_soon_threadsafe(self.stop, "user")

    @property
    def closed(self) -> bool:
        return self._closed or self.events.closed

    async def close(self) -> None:
        if self._stop_task is not None:
            await asyncio.gather(self._stop_task, return_exceptions=True)
            return
        if self._closed:
            return
        self._cancel_everything()
        await self._cleanup("closed")

    async def wait_cleanup(self) -> None:
        """Espera a que termine el cierre en segundo plano de `stop()` (si lo hay)."""
        if self._stop_task is not None:
            await asyncio.gather(self._stop_task, return_exceptions=True)

    def _cancel_everything(self) -> None:
        self._stopped = True
        self._closed = True
        for task in (self._turn, self._worker, self._perception, self._intro):
            if task is not None and not task.done():
                task.cancel()
        for future in list(self._pending_confirms.values()):
            if not future.done():
                future.set_result(False)
        self._pending_confirms.clear()

    @property
    def stopped(self) -> bool:
        return self._stopped

    def stop(self, reason: str = "stop") -> None:
        if self._stopped:
            return
        self._cancel_everything()
        self._stop_task = asyncio.create_task(self._finish_stop(reason))

    async def _finish_stop(self, reason: str) -> None:
        await self._cleanup(reason)

    async def _cleanup(self, reason: str) -> None:
        tasks = [task for task in (self._worker, self._perception, self._turn, self._intro) if task is not None]
        steps: list[tuple[str, Callable[[], Awaitable[Any]]]] = [
            ("las tareas", lambda: asyncio.gather(*tasks, return_exceptions=True)),
            ("la fuente", self.source.close),
            ("el oído", self.ear.drain),
            ("el overlay", lambda: close_overlay(self.overlay)),
        ]
        for what, step in steps:
            # Cada pieza con su plazo: una trabada (el portal que no lee, Whisper colgado) no puede dejar la
            # sesión sin cerrar, porque el gestor espera este cierre para abrir la próxima (/optimus 17/12).
            try:
                await asyncio.wait_for(step(), CLEANUP_STEP_TIMEOUT_S)
            except TimeoutError:
                logger.warning("hablationx: %s no cerró en %.0f s; sigo con el cierre", what, CLEANUP_STEP_TIMEOUT_S)
            except Exception as exc:  # noqa: BLE001 - termino el cierre aunque falle una pieza
                logger.warning("hablationx: falló el cierre de %s: %s", what, exc)
        logger.info("hablationx %s: cerré la sesión (%s)", self.id, reason)
        await self.events.emit({"kind": "session.closed", "session_id": self.id, "reason": reason})

    # --- API para la persona -------------------------------------------------------------

    async def say(self, text: str, *, interrupt: bool = True, source: str = "text") -> None:
        text = text.strip()
        if not text or self._stopped:
            return
        item = UserInput(text=text, interrupt=interrupt, source=source)
        await self.events.emit({"kind": "user.text", "text": text, "interrupt": interrupt, "source": source})
        answer = confirm_answer(text) if self._pending_confirms else None
        if answer is not None:
            # Con la tarjeta abierta, «sí» o «no» contestan: antes la voz cortaba el turno que esperaba el Sí y la
            # acción se cancelaba (/optimus 17/12).
            await self.resolve_confirm(answer)
            return
        if is_stop_phrase(text):
            self.stop("user")
            return
        if not self._guard_up:
            # Desde que habla, mover el mouse o hacer clic corta (además de «cortá»). Antes no: al tocar el
            # átomo la mano sigue con el mouse y cortaba la sesión sin que dijera nada (17/12).
            self._guard_up = True
            await send_overlay(self.overlay, {"op": "guard", "on": True})
        await self._inbox.put(item)
        if interrupt:
            await self.interrupt(source=source)

    async def interrupt(self, *, source: str = "user") -> bool:
        """La persona toma el control: corta el turno en curso, si hay uno."""
        turn = self._turn
        if turn is None or turn.done():
            return False
        await self._emit({"kind": "interrupted", "source": source})
        turn.cancel()
        return True

    async def resolve_confirm(self, ok: bool, confirm_id: str | None = None) -> bool:
        target = confirm_id or self._latest_confirm
        if target is None:
            return False
        future = self._pending_confirms.get(target)
        if future is None or future.done():
            return False
        future.set_result(bool(ok))
        return True

    async def feed_audio(self, pcm: bytes, sample_rate: int = 16000) -> bool:
        if self._stopped:
            return False
        return await self.ear.feed(pcm, sample_rate=sample_rate)

    async def set_speed(self, *, model_speed: str | None = None, action_speed: str | None = None) -> dict[str, Any]:
        if model_speed is not None:
            self.config.model_speed = model_speed if model_speed in ALLOWED_MODEL_SPEEDS else "default"
        if action_speed is not None and action_speed in ACTION_SPEEDS:
            self.config.action_speed = action_speed
            self.player.action_speed = action_speed
        await self.events.emit({"kind": "config", **self.config.as_dict()})
        return self.config.as_dict()

    async def clear_overlay(self) -> None:
        await send_overlay(self.overlay, {"op": "clear"})
        await self.events.emit({"kind": "overlay.cleared"})

    def status(self) -> dict[str, Any]:
        return {
            "session_id": self.id,
            "state": self._state,
            "stopped": self._stopped,
            "config": self.config.as_dict(),
            "frame": self._latest_frame.primary.as_dict()
            if self._latest_frame and self._latest_frame.primary
            else None,
            "metrics": self._metrics.snapshot(),
            "source_errors": list(getattr(self.source, "errors", []))[-5:],
        }

    def latest_frame(self) -> Frame | None:
        return self._latest_frame

    def evidence(self) -> list[dict[str, Any]]:
        return [record.as_dict() for record in self.ledger.records]

    # --- helpers -------------------------------------------------------------------------

    async def _emit(self, event: dict[str, Any]) -> None:
        await self.events.emit(event)

    async def _sleep_async(self, seconds: float) -> None:
        result = self._sleep(seconds)
        if inspect.isawaitable(result):
            await result

    def _set_state(self, state: str) -> None:
        if state != self._state:
            self._state = state
            task = asyncio.create_task(self.events.emit({"kind": "state", "state": state}))
            self._state_tasks.add(task)
            task.add_done_callback(self._state_tasks.discard)

    async def _on_ear_event(self, event: dict[str, Any]) -> None:
        kind = event.get("kind")
        await self.events.emit(event)
        if kind == "heard" and event.get("text"):
            if is_likely_hallucination(str(event["text"])):
                # Whisper rellena el silencio con «Subtítulos realizados por…»: no es un pedido (17/12).
                logger.info("hablationx %s: descarto una frase que Whisper inventó", self.id)
                return
            self._metrics.voice_utterances += 1
            await self.say(str(event["text"]), interrupt=True, source="voice")

    async def _confirm(self, request: dict[str, Any]) -> bool:
        confirm_id = str(request.get("id") or uuid.uuid4().hex[:8])
        future: asyncio.Future[bool] = asyncio.get_running_loop().create_future()
        self._pending_confirms[confirm_id] = future
        self._latest_confirm = confirm_id
        self._metrics.confirmations += 1
        try:
            return await asyncio.wait_for(future, timeout=self.config.confirm_timeout_s)
        except TimeoutError:
            await self.events.emit({"kind": "confirm.expired", "id": confirm_id})
            return False
        except asyncio.CancelledError:
            await self.events.emit({"kind": "confirm.cancelled", "id": confirm_id})
            raise
        finally:
            self._pending_confirms.pop(confirm_id, None)
            if self._latest_confirm == confirm_id:
                self._latest_confirm = None

    async def _wait_frame(self, timeout: float = 2.0) -> Frame | None:
        if self._latest_frame is not None:
            return self._latest_frame
        with contextlib.suppress(TimeoutError):
            await asyncio.wait_for(self._frame_event.wait(), timeout=timeout)
        return self._latest_frame

    async def _wait_for_change(self, previous_digest: str | None, timeout: float) -> Frame | None:
        """Espera a que la pantalla cambie tras un gesto (sin bloquear si no cambia).

        Sólo vale un cuadro capturado `SETTLE_MIN_S` después del gesto: antes llega alguno distinto sólo por la
        barra de arriba (CPU, reloj) y sin el efecto todavía, y el modelo lo repetía (17/12).
        """
        if timeout <= 0:
            return self._latest_frame
        now = self._clock()
        deadline = now + timeout
        not_before = now + min(SETTLE_MIN_S, timeout)
        while self._clock() < deadline:
            frame = self._latest_frame
            if frame is not None and frame.digest != previous_digest and frame.ts >= not_before:
                return frame
            remaining = max(0.01, min(0.05, deadline - self._clock()))
            self._frame_event.clear()
            with contextlib.suppress(TimeoutError):
                await asyncio.wait_for(self._frame_event.wait(), timeout=remaining)
        return self._latest_frame

    # --- percepción continua -------------------------------------------------------------

    async def _perceive_loop(self) -> None:
        emitted_error = False
        while not self._stopped:
            started = self._clock()
            fps = max(1.0, float(self.config.fps))
            period = 1.0 / fps
            try:
                frame = await self.source.capture(
                    max_width=self.config.max_width,
                    quality=self.config.jpeg_quality,
                    fps=fps,
                )
            except asyncio.CancelledError:
                raise
            except Exception as exc:  # noqa: BLE001 - la fuente no puede tumbar la sesión
                self._metrics.capture_errors += 1
                now = self._clock()
                if not emitted_error or now - self._last_source_error_at > 5.0:
                    emitted_error = True
                    self._last_source_error_at = now
                    await self.events.emit({"kind": "source.error", "text": str(exc)})
                if getattr(self.source, "dead_reason", None):
                    # El ayudante del portal se cerró y no vuelve: sin ver ni actuar no hay sesión. Cerrarla
                    # apaga el átomo en el shell, y tocarlo de nuevo abre un portal nuevo (17/12).
                    logger.warning("hablationx %s: se cortó la captura: %s", self.id, exc)
                    self.stop("source")
                    return
                await asyncio.sleep(min(0.5, period))
                continue
            self._metrics.capture_frames += 1
            self._metrics.capture_ms.append(frame.capture_ms)
            previous = self._latest_frame
            changed = previous is None or frame.digest != previous.digest
            if changed:
                self._metrics.capture_changed += 1
                if self._model_busy:
                    self._metrics.frames_skipped_while_busy += 1
                self._latest_frame = frame
                self._frame_event.set()
                await self.events.emit(
                    {
                        "kind": "frame",
                        "digest": frame.digest,
                        "ts": round(frame.ts, 3),
                        "shots": [shot.as_dict() for shot in frame.shots],
                        "capture_ms": round(frame.capture_ms, 1),
                    }
                )
            else:
                # Mismo contenido: se conserva el cuadro pero con la hora nueva (más fiel al reloj).
                self._latest_frame = Frame(
                    shots=frame.shots, ts=frame.ts, digest=frame.digest, capture_ms=frame.capture_ms
                )
            elapsed = self._clock() - started
            delay = max(0.0, period - elapsed)
            if delay > 0:
                await asyncio.sleep(delay)

    # --- worker de instrucciones ---------------------------------------------------------

    async def _worker_loop(self) -> None:
        try:
            while not self._stopped:
                item = await self._inbox.get()
                if self._stopped:
                    break
                task = asyncio.create_task(self._converse(item), name=f"hablationx-turn-{self.id}")
                self._turn = task
                self.ear.silence_s = BUSY_SILENCE_S
                try:
                    await asyncio.wait({task})
                finally:
                    self._turn = None
                    self.ear.silence_s = REQUEST_SILENCE_S
                if task.cancelled():
                    self._set_state("listening")
                    continue
                exc = task.exception()
                if exc is not None:
                    logger.warning("hablationx %s: turno falló: %s", self.id, exc)
                    await self.events.emit({"kind": "error", "text": str(exc)})
                self._set_state("listening")
        except asyncio.CancelledError:
            raise

    # --- conversación --------------------------------------------------------------------

    def _system_message(self) -> dict[str, Any]:
        return {"role": "system", "content": SYSTEM_PROMPT}

    async def _screen_in_numbers(self, frame: Frame | None) -> str | None:
        """La ventana activa en números si se le puede creer (ver `marks.py`); None si va la captura."""
        if not self.config.marks or frame is None:
            return None
        return marks_text(await self._policy.window_snapshot(), frame)

    def _observation_message(
        self, text: str, frame: Frame | None, *, header: str = "", marks: str | None = None
    ) -> ModelMessage:
        lines = []
        if header:
            lines.append(header)
        lines.append(text)
        if marks is not None:
            # Sin imagen: el turno baja de 2,1–3,4 s a 0,6–1,3 s con Muse Ember (17/12).
            brief = "\n".join([*lines, "[pantalla en números anterior omitida]"])
            lines.append(marks)
            return ModelMessage(role="user", content="\n".join(lines), brief=brief)
        if frame is None:
            lines.append("(Sin captura de pantalla disponible; respondé en texto.)")
            return ModelMessage(role="user", content="\n".join(lines))
        content: list[dict[str, Any]] = [{"type": "text", "text": "\n".join(lines)}]
        for shot in frame.shots:
            content.append(
                {
                    "type": "text",
                    "text": f"[pantalla {shot.index}: escritorio {shot.w}x{shot.h} en ({shot.x},{shot.y}), imagen {shot.image_w}x{shot.image_h}]",
                }
            )
            content.append({"type": "image_url", "image_url": {"url": frame.data_url(shot)}})
        return ModelMessage(role="user", content=content)

    @staticmethod
    def _strip_old_images(history: list[ModelMessage]) -> None:
        """Deja una sola imagen (la más reciente) para no gastar contexto en cuadros viejos."""
        last_image_message = -1
        for index, message in enumerate(history):
            parts = message.content if isinstance(message.content, list) else []
            if any(isinstance(part, dict) and part.get("type") == "image_url" for part in parts):
                last_image_message = index
        for index, message in enumerate(history):
            if index != last_image_message and isinstance(message.content, list):
                message.content = [
                    {"type": "text", "text": "[imagen anterior omitida]"}
                    if isinstance(part, dict) and part.get("type") == "image_url"
                    else part
                    for part in message.content
                ]

    def _trim_history(self) -> list[dict[str, Any]]:
        if self.config.history_messages <= 0:
            last_user = max((i for i, message in enumerate(self._history) if message.role == "user"), default=0)
            history = self._history[last_user:]
        else:
            history = self._history[-(self.config.history_messages * 2) :]
            # No empezar con un resultado de herramienta huérfano.
            while history and history[0].role == "tool":
                history = history[1:]
        self._strip_old_images(history)
        self._strip_old_screens(history)
        return [self._system_message(), *(message.as_payload() for message in history)]

    @staticmethod
    def _strip_old_screens(history: list[ModelMessage]) -> None:
        """Deja sólo la última pantalla en números: cada una son hasta 70 renglones y las viejas ya no valen.

        20/12, deepseek-flash: en la vuelta 10 iban 18.441 tokens de entrada con todas y 4.545 con la última.
        """
        screens = [index for index, message in enumerate(history) if message.brief is not None]
        for index in screens[:-1]:
            history[index].content = history[index].brief
            history[index].brief = None

    async def _open_directly(self, instruction: UserInput) -> bool:
        """El camino rápido: «abrí Chrome» con una app clara se abre sin pasar por el modelo.

        Lucas (18/12): un bot que sigue un flujo y usa la IA de respaldo. Si el nombre no está claro (o no hay
        tal app), el pedido sigue al modelo, que tiene `open` y la pantalla.
        """
        text, profile = self.player.apps.split_profile(instruction.text)
        extra = {"profile": profile.name} if profile else {}
        searched = search_parts(text)
        if searched is not None:
            return await self._search_directly(instruction, searched, extra)
        wanted = open_request(text)
        if wanted is None:
            return False
        if profile is not None and self.player.apps.site(wanted) is None:
            return False
        await self.player.apps.warm()
        if self.player.apps.site(wanted) is None and len(self.player.apps.find(wanted)) != 1:
            return False
        self._set_state("acting")
        outcome = await self.player.perform(
            "open", {"app": wanted, **extra}, frame=self._latest_frame, action_id="open_direct"
        )
        if self._stopped:
            return True
        summary = str(outcome.get("summary") or "")
        self._history.append(ModelMessage(role="user", content=instruction.text))
        self._history.append(ModelMessage(role="assistant", content=summary))
        if outcome.get("status") == "done":
            await self.player.perform("say", {"text": summary}, frame=None, action_id="open_direct_say")
            await self.player.perform("done", {"summary": summary}, frame=None, action_id="open_direct_done")
        else:
            await self.events.emit({"kind": "error", "text": summary or "No pude abrirla."})
        return True

    async def _search_directly(self, instruction: UserInput, search: Search, extra: dict[str, str]) -> bool:
        """«Buscá gatos en YouTube»: su página de resultados, sin pasar por el modelo."""
        self._set_state("acting")
        outcome = await self.player.perform(
            "open", {"app": search.url, **extra}, frame=self._latest_frame, action_id="search_direct"
        )
        if self._stopped:
            return True
        site = SITE_NAMES.get(search.site, search.site.title())
        summary = f"Busqué «{search.query}» en {site}."
        if outcome.get("opened") is False:
            summary = f"Pedí buscar «{search.query}» en {site}; el navegador todavía no contestó."
        if outcome.get("status") != "done":
            # Lo que queda en la charla es lo que pasó: con «Busqué…» el turno siguiente partía de una búsqueda
            # que no hubo (OCR, /optimus 19/12).
            summary = str(outcome.get("summary") or "No pude buscarlo.")
        self._history.append(ModelMessage(role="user", content=instruction.text))
        self._history.append(ModelMessage(role="assistant", content=summary))
        if outcome.get("status") == "done":
            await self.player.perform("say", {"text": summary}, frame=None, action_id="search_direct_say")
            await self.player.perform("done", {"summary": summary}, frame=None, action_id="search_direct_done")
        else:
            await self.events.emit({"kind": "error", "text": summary})
        return True

    async def _converse(self, instruction: UserInput) -> None:
        self._gestures.clear()
        self._refused_repeats = 0
        # Qué camino tomó cada pedido, sin lo que dijo: el 19/12 «no hizo nada» y el registro no decía si el pedido
        # llegó, si fue por el camino rápido o si esperaba al modelo.
        words = len(instruction.text.split())
        if await self._open_directly(instruction):
            logger.info("hablationx %s: pedido de %d palabras por el camino rápido", self.id, words)
            return
        logger.info("hablationx %s: pedido de %d palabras al modelo", self.id, words)
        frame = await self._wait_frame(timeout=1.5)
        self._set_state("thinking")
        try:
            marks = await self._screen_in_numbers(frame)
            self._history.append(self._observation_message(instruction.text, frame, marks=marks))
            for turn_index in range(self.config.max_turns):
                if self._stopped:
                    return
                turn = await self._model_turn(turn_index)
                if self._stopped:
                    return
                if turn.mute:
                    logger.warning(
                        "hablationx %s: el modelo terminó sin contestar (%s); reintento", self.id, turn_index
                    )
                    turn = await self._model_turn(turn_index)
                    if self._stopped:
                        return
                    if turn.mute:
                        await self._say_stuck()
                        return
                if turn.awaiting_user or turn.done or not turn.calls:
                    return
                # Anotar y decir no cambian la pantalla: mirarla otra vez no trae nada nuevo y costaba una
                # vuelta entera del modelo (2,1 s medidos el 17/12) sólo para decir «terminé».
                # Si algo falló (por ejemplo, una anotación sin coordenadas), el modelo ve el error y se corrige.
                if all(call.name in SCREEN_NEUTRAL_TOOLS for call in turn.calls) and all(
                    outcome.get("status") == "done" for _call, outcome in turn.results
                ):
                    return
                # Siguiente turno: esperar un instante a que la pantalla refleje lo hecho y mirar de nuevo.
                previous_digest = self._latest_frame.digest if self._latest_frame else None
                acted = any(call.name in ACTING_TOOLS for call in turn.calls)
                waited_from = self._clock()
                # Sin tocar la pantalla (look, say…) no hay nada que esperar: eran 340–370 ms por «look» (20/12).
                settle = self.config.frame_settle_timeout_s if acted else 0.0
                fresh = await self._wait_for_change(previous_digest, settle)
                read_from = self._clock()
                # Tras abrir va la imagen: la página recién abierta no está en la lista y el modelo gastaba una
                # vuelta entera en pedir «look» (20/12: la vuelta después de open fue siempre look).
                wants_image = any(call.name in IMAGE_AFTER_TOOLS for call in turn.calls)
                unchanged = fresh is not None and fresh.digest == previous_digest
                marks = None if wants_image else await self._screen_in_numbers(fresh)
                logger.info(
                    "hablationx %s: entre vueltas: espera %d ms, ventana en números %d ms",
                    self.id,
                    (read_from - waited_from) * 1000,
                    (self._clock() - read_from) * 1000,
                )
                self._history.append(
                    self._observation_message(
                        UNCHANGED_SCREEN
                        if acted and unchanged
                        else "Mirá cómo quedó la pantalla y seguí con el pedido. Si terminaste, usá done(summary).",
                        fresh,
                        header=f"[turno {turn_index + 1}: pantalla actualizada]",
                        marks=marks,
                    )
                )
            await self.events.emit({"kind": "limit", "text": f"Llegué al tope de {self.config.max_turns} turnos."})
        finally:
            self._model_busy = False

    def _repeated_gesture(self, name: str, args: dict[str, Any]) -> dict[str, Any] | None:
        """El mismo gesto sobre la misma pantalla quieta no se repite: «Enviar» dos veces manda dos veces."""
        if name not in ACTING_TOOLS or name == "move":
            return None
        digest = self._latest_frame.digest if self._latest_frame is not None else None
        gesture = (_gesture_signature(name, args), digest or "")
        if digest is not None and gesture in self._gestures:
            what = describe_action(name, args)
            return {
                "status": "error",
                "summary": f"No lo repito: ya hice «{what}» y la pantalla no cambió. "
                "Si con eso alcanzaba, terminá con done(summary).",
            }
        self._gestures.add(gesture)
        return None

    async def _give_up_repeating(self) -> None:
        """El modelo insiste en repetir sobre la pantalla quieta: se da por hecho y se dice, en vez de seguir."""
        await self.player.perform("say", {"text": GAVE_UP_REPEATING}, frame=None, action_id="repeat_say")
        await self.player.perform("done", {"summary": GAVE_UP_REPEATING}, frame=None, action_id="repeat_done")

    async def _say_stuck(self) -> None:
        """Dos turnos seguidos sin respuesta: que se vea y se oiga, en vez de quedar escuchando callado."""
        text = MUTE_MESSAGE
        await self.events.emit({"kind": "error", "text": text})
        await self.player.perform("say", {"text": text}, frame=None, action_id="stuck")

    async def _model_turn(self, turn_index: int) -> TurnState:
        state = TurnState()
        await self.events.emit({"kind": "turn.start", "index": turn_index})
        tool_queue: asyncio.Queue[ToolCallDone | None] = asyncio.Queue()
        assistant_text: list[str] = []
        first_token_at: float | None = None
        #: El primer texto o la primera herramienta: una vuelta de sólo herramientas no tiene texto (19/12: «-1,0»).
        first_data_at: float | None = None
        stream_ended_at: float | None = None
        stream_done = StreamDone()
        turn_started = self._clock()
        self._metrics.model_turns += 1
        self._model_busy = True

        async def action_worker() -> None:
            while True:
                call = await tool_queue.get()
                if call is None:
                    return
                if state.action_count >= self.config.max_actions:
                    outcome = {"status": "error", "summary": "tope de acciones alcanzado"}
                else:
                    args, error = validate_tool_arguments(call.arguments)
                    if error:
                        outcome = {"status": "error", "summary": error}
                    elif (repeated := self._repeated_gesture(call.name, args)) is not None:
                        outcome = repeated
                        await self.events.emit(
                            {"kind": "action.done", "id": call.call_id, "name": call.name, **outcome}
                        )
                        self._refused_repeats += 1
                        if self._refused_repeats >= MAX_REFUSED_REPEATS:
                            await self._give_up_repeating()
                            state.results.append((call, outcome))
                            state.done = True
                            return
                    else:
                        state.action_count += 1
                        if call.name in ACTING_TOOLS:
                            self._set_state("acting")
                        outcome = await self.player.perform(
                            call.name,
                            args,
                            frame=self._latest_frame,
                            action_id=call.call_id or f"call_{state.action_count}",
                        )
                status = str(outcome.get("status") or "error")
                self._metrics.actions[status] = self._metrics.actions.get(status, 0) + 1
                if outcome.get("elapsed_ms") is not None:
                    self._metrics.action_ms.append(float(outcome["elapsed_ms"]))
                state.results.append((call, outcome))
                if outcome.get("awaiting_user"):
                    state.awaiting_user = True
                if call.name == "done":
                    state.done = True
                    return
                if state.action_count >= self.config.max_actions:
                    return

        action_task = asyncio.create_task(action_worker(), name=f"hablationx-actions-{self.id}")
        try:
            messages = self._trim_history()
            stream = self.model.stream(messages, TOOLS, model_speed=self.config.model_speed)
            async with contextlib.aclosing(stream) as item_stream:
                async for item in item_stream:
                    if first_data_at is None and isinstance(item, (TextDelta, ToolCallDone)):
                        first_data_at = self._clock()
                    if isinstance(item, TextDelta):
                        if first_token_at is None:
                            first_token_at = self._clock()
                            self._metrics.model_ttft_ms.append((first_token_at - turn_started) * 1000)
                        assistant_text.append(item.text)
                        await self.events.emit({"kind": "assistant.delta", "text": item.text})
                    elif isinstance(item, ToolCallDone):
                        if not item.call_id:
                            item.call_id = f"call_{turn_index}_{len(state.calls)}"
                        item.arguments = _usable_arguments(item, "".join(assistant_text))
                        state.calls.append(item)
                        await self.events.emit(
                            {
                                "kind": "tool.call",
                                "id": item.call_id,
                                "name": item.name,
                                "description": describe_action(item.name, parse_tool_arguments(item.arguments)),
                                "arguments": item.arguments,
                            }
                        )
                        await tool_queue.put(item)
                    elif isinstance(item, StreamDone):
                        stream_done = item
            stream_ended_at = self._clock()
            await tool_queue.put(None)
            await asyncio.gather(action_task, return_exceptions=False)
        except asyncio.CancelledError:
            with contextlib.suppress(asyncio.QueueFull):
                tool_queue.put_nowait(None)
            action_task.cancel()
            await asyncio.gather(action_task, return_exceptions=True)
            await self.events.emit({"kind": "turn.cancelled", "index": turn_index})
            raise
        except Exception as exc:  # noqa: BLE001 - el error va al evento y la sesión sigue viva
            self._metrics.model_errors += 1
            await self.events.emit({"kind": "model.error", "text": str(exc)})
            with contextlib.suppress(asyncio.QueueFull):
                tool_queue.put_nowait(None)
            action_task.cancel()
            await asyncio.gather(action_task, return_exceptions=True)
            raise
        elapsed_ms = (self._clock() - turn_started) * 1000
        self._metrics.model_turn_ms.append(elapsed_ms)
        self._metrics.last_latency_ms = {
            **self._metrics.last_latency_ms,
            "turn": round(elapsed_ms, 1),
            "ttft": round((first_token_at - turn_started) * 1000, 1) if first_token_at else 0.0,
        }
        if stream_done.usage is not None:
            self._metrics.last_latency_ms["input_tokens"] = float(stream_done.usage.input_tokens)
            self._metrics.last_latency_ms["output_tokens"] = float(stream_done.usage.output_tokens)
        text = "".join(assistant_text)
        state.text = text
        ended = stream_ended_at if stream_ended_at is not None else self._clock()
        first_data_s = (first_data_at if first_data_at is not None else ended) - turn_started
        usage = stream_done.usage
        logger.info(
            "hablationx %s: vuelta %d del modelo en %.1f s (modelo %.1f s, primer dato %.1f s, %s tokens de entrada; "
            "acciones %.1f s, %d acciones)",
            self.id,
            turn_index + 1,
            elapsed_ms / 1000,
            ended - turn_started,
            first_data_s,
            usage.input_tokens if usage is not None else "?",
            (self._clock() - ended),
            len(state.calls),
        )
        if state.mute:
            # Un mensaje del asistente vacío no le sirve al modelo y algunos proveedores lo rechazan.
            await self.events.emit(
                {
                    "kind": "turn.end",
                    "index": turn_index,
                    "text": "",
                    "tools": 0,
                    "elapsed_ms": round(elapsed_ms, 1),
                    "reason": stream_done.reason,
                }
            )
            return state
        assistant = ModelMessage(
            role="assistant",
            content=text or None,
            tool_calls=[
                {
                    "id": call.call_id or f"call_{index}",
                    "type": "function",
                    "function": {"name": call.name, "arguments": call.arguments},
                }
                for index, call in enumerate(state.calls)
            ],
        )
        self._history.append(assistant)
        if text:
            await self.events.emit({"kind": "assistant.message", "text": text})
            if not any(call.name in ("say", "ask") for call in state.calls):
                # Hay modelos que contestan en el texto y no llaman a `say`: sin esto no se veía nada (17/12).
                await self.player.perform("say", {"text": text}, frame=None, action_id=f"text_{turn_index}")
        results_by_id = {call.call_id or f"call_{i}": outcome for i, (call, outcome) in enumerate(state.results)}
        for index, call in enumerate(state.calls):
            call_id = call.call_id or f"call_{index}"
            outcome = results_by_id.get(call_id, {"status": "error", "summary": "sin resultado"})
            self._history.append(
                ModelMessage(
                    role="tool",
                    content=json.dumps(
                        {"status": outcome.get("status"), "summary": outcome.get("summary")},
                        ensure_ascii=False,
                    ),
                    tool_call_id=call_id,
                )
            )
        await self.events.emit(
            {
                "kind": "turn.end",
                "index": turn_index,
                "text": text,
                "tools": len(state.calls),
                "elapsed_ms": round(elapsed_ms, 1),
                "reason": stream_done.reason,
            }
        )
        return state
