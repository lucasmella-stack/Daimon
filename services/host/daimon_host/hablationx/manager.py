"""Ciclo de vida de sesiones Hablationx y selección de infraestructura (fuera de las rutas HTTP)."""

from __future__ import annotations

import asyncio
import importlib.util
import logging
import os
from collections.abc import Callable
from typing import Any

from fastapi import HTTPException

from ..agents.endpoints import resolve_agent_endpoint, resolve_vision_endpoint
from .audio import EmptyTranscriber, Transcriber, WhisperTranscriber
from .capture import ComputerSessionScreenSource, PortalStream, ScreenSource, default_source
from .input import ACTION_SPEEDS, HablationxHands, PyAutoGuiHablationxHands
from .model import OpenAICompatModel
from .overlay import default_overlay
from .policy import HablationxPolicy, default_snapshot_provider, level_from
from .session import HablationxSession, SessionConfig

logger = logging.getLogger("daimon-host.hablationx")

DEFAULT_SNAPSHOT_PROVIDER = default_snapshot_provider


def screenshot_backend_available() -> bool:
    """La captura de respaldo (`mss`) sólo anda fuera de Wayland y si está instalada."""
    return not os.environ.get("WAYLAND_DISPLAY") and importlib.util.find_spec("mss") is not None


class HablationxManager:
    """Crea y guarda las sesiones; las fábricas se inyectan en tests."""

    def __init__(
        self,
        *,
        connections: Any = None,
        model_factory: Callable[[SessionConfig], Any] | None = None,
        source_factory: Callable[[SessionConfig], Any] | None = None,
        hands_factory: Callable[[Any], Any] | None = None,
        overlay_factory: Callable[[], Any] | None = None,
        transcriber_factory: Callable[[], Transcriber] | None = None,
        snapshot_provider: Callable[..., Any] | None = None,
    ) -> None:
        self.connections = connections
        self._model_factory = model_factory
        self._source_factory = source_factory
        self._hands_factory = hands_factory
        self._overlay_factory = overlay_factory
        self._transcriber_factory = transcriber_factory
        self._snapshot_provider = snapshot_provider or DEFAULT_SNAPSHOT_PROVIDER
        self.sessions: dict[str, HablationxSession] = {}
        self._create_lock = asyncio.Lock()

    def _default_model(self, config: SessionConfig) -> Any:
        # El modelo elegido en el chat maneja la compu; sin elección, la vista configurada.
        ref = config.model_ref
        if ref == "local" or (ref and ref.startswith("connection:")):
            try:
                return OpenAICompatModel(resolve_agent_endpoint(ref, connections=self.connections))
            except ValueError as exc:
                logger.warning("hablationx: el modelo elegido no está disponible (%s); miro con la vista", exc)
        return OpenAICompatModel(resolve_vision_endpoint(self.connections))

    async def _open_default_capture(self, config: SessionConfig) -> tuple[ScreenSource, HablationxHands]:
        source = default_source(config.max_width, config.jpeg_quality, config.fps)
        if isinstance(source, PortalStream):
            try:
                await source.connect()
                return source, source
            except Exception as exc:  # noqa: BLE001 - sin portal se cae al respaldo, si lo hay
                await source.close()
                if not screenshot_backend_available():
                    # En Wayland el portal es la única forma de ver la pantalla: sin él la sesión quedaba
                    # ciega, fallando en cada cuadro (17/12). Mejor decirlo ya.
                    logger.warning("hablationx: el portal no abrió (%s) y no hay respaldo", exc)
                    raise HTTPException(
                        status_code=503,
                        detail="No pude ver la pantalla: el portal de GNOME no respondió. Probá de nuevo y aceptá el permiso.",
                    ) from exc
                logger.warning("hablationx: el portal no abrió (%s); uso captura de respaldo", exc)
                source = ComputerSessionScreenSource()
        try:
            hands: HablationxHands = PyAutoGuiHablationxHands()
            import pyautogui  # noqa: F401

            logger.info("hablationx: usando pyautogui para las manos")
        except Exception as exc:  # noqa: BLE001 - sin pyautogui: modo mirar
            from .input import NullHands

            logger.warning("hablationx: pyautogui no está disponible (%s); sigo en modo mirar", exc)
            hands = NullHands()
        return source, hands

    async def create(self, body: Any) -> HablationxSession:
        async with self._create_lock:
            return await self._create_locked(body)

    async def _create_locked(self, body: Any) -> HablationxSession:
        await self._wait_closed_sessions()
        self._prune()
        # Hay una sola persona: el último que abre manda. Una sesión vieja (que nadie escucha, o cuyos
        # ayudantes murieron) no puede dejar a Hablationx bloqueado para siempre (17/12).
        for old in list(self.sessions.values()):
            logger.info("hablationx: cierro la sesión %s para abrir otra", old.id)
            old.stop("replaced")
            await old.wait_cleanup()
        self._prune()
        config = SessionConfig(
            model_speed=body.model_speed,
            action_speed=body.action_speed if body.action_speed in ACTION_SPEEDS else "balanced",
            level=level_from(body.level),
            max_fps=body.max_fps,
            max_width=body.max_width,
            jpeg_quality=body.jpeg_quality,
            max_turns=body.max_turns,
            accent=getattr(body, "accent", None),
            model_ref=getattr(body, "model", None),
        )
        source: Any = None
        overlay: Any = None
        session: HablationxSession | None = None
        try:
            model = self._model_factory(config) if self._model_factory else self._default_model(config)
            if self._source_factory is not None:
                source = self._source_factory(config)
                if asyncio.iscoroutine(source):
                    source = await source
                hands = self._hands_factory(source) if self._hands_factory is not None else source
            else:
                source, hands = await self._open_default_capture(config)
                if self._hands_factory is not None:
                    hands = self._hands_factory(source)
            overlay = self._overlay_factory() if self._overlay_factory else default_overlay()
            if self._transcriber_factory is not None:
                transcriber = self._transcriber_factory()
            elif self._source_factory is None:
                transcriber = WhisperTranscriber(language=config.language)
            else:
                transcriber = EmptyTranscriber()
            session = HablationxSession(
                config=config,
                model=model,
                source=source,
                hands=hands,
                overlay=overlay,
                policy=HablationxPolicy(config.level, snapshot_provider=self._snapshot_provider),
                transcriber=transcriber,
            )
            self.sessions[session.id] = session
            session.start()
            if body.goal:
                await session.say(body.goal)
            return session
        except Exception:
            if session is not None:
                self.sessions.pop(session.id, None)
                await session.close()
            else:
                if source is not None and hasattr(source, "close"):
                    try:
                        await source.close()
                    except Exception as exc:  # noqa: BLE001
                        logger.warning("hablationx: falló el cierre tras error de creación: %s", exc)
                if overlay is not None and hasattr(overlay, "close"):
                    try:
                        overlay.close()
                    except Exception as exc:  # noqa: BLE001
                        logger.warning("hablationx: falló el cierre del overlay tras error: %s", exc)
            raise

    async def _wait_closed_sessions(self) -> None:
        for session in list(self.sessions.values()):
            if session.closed:
                await session.wait_cleanup()

    def _prune(self) -> None:
        for session_id in [sid for sid, session in self.sessions.items() if session.closed]:
            self.sessions.pop(session_id, None)

    def get(self, session_id: str) -> HablationxSession:
        session = self.sessions.get(session_id)
        if session is None:
            self._prune()
            session = self.sessions.get(session_id)
        if session is None:
            raise HTTPException(status_code=404, detail="No existe esa sesión de Hablationx.")
        return session


_shared: HablationxManager | None = None


def set_shared_manager(manager: HablationxManager) -> None:
    """El host arma un gestor y lo comparten las rutas, la pantallita y el Equipo: una sola pantalla."""
    global _shared
    _shared = manager


def shared_manager(connections: Any = None) -> HablationxManager:
    """El gestor del host; si no hay (un ejecutor fuera del servidor), uno propio con esas conexiones."""
    global _shared
    if _shared is None:
        _shared = HablationxManager(connections=connections, snapshot_provider=DEFAULT_SNAPSHOT_PROVIDER)
    return _shared


def show_log() -> None:
    """Que el registro del host muestre qué hizo Hablationx y por qué cerró. El host sólo mostraba avisos: tras la
    prueba del 19/12 no se sabía si la sesión cerró por el mouse, por voz o por error."""
    log = logging.getLogger("daimon-host.hablationx")
    if any(getattr(handler, "hablationx", False) for handler in log.handlers):
        return
    handler = logging.StreamHandler()
    handler.hablationx = True  # type: ignore[attr-defined]
    handler.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(message)s", "%H:%M:%S"))
    log.addHandler(handler)
    log.setLevel(logging.INFO)
