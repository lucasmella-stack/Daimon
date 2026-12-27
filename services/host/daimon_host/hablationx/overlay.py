"""Overlay de anotaciones de Hablationx: texto, marcas y puntero sobre la pantalla.

Envuelve al ayudante GTK3 (`helpers/hablationx_overlay.py`), que dibuja ventanas override-redirect
transparentes por pantalla en XWayland —la misma técnica que la estela de Daimon— pero con
comandos por línea JSON: puntero, círculos, rectángulos, flechas, textos y globos de diálogo.
Si el ayudante no arranca (sin GTK, sin display), `SubprocessOverlay.send` no hace nada y la
sesión sigue funcionando: el overlay es una ayuda visual, no un requisito para actuar.
"""

from __future__ import annotations

import contextlib
import inspect
import json
import logging
import subprocess
import sys
import threading
from collections.abc import Callable
from pathlib import Path
from typing import Any, Protocol

from ..child_env import sanitized_child_environment
from ..linux_hands import SYSTEM_PYTHON

logger = logging.getLogger("daimon-host.hablationx")
HELPER = Path(__file__).resolve().parent.parent / "helpers" / "hablationx_overlay.py"


class OverlayHandle(Protocol):
    """Lo que la sesión necesita de un overlay (sirve el ayudante real o uno de mentira)."""

    def send(self, command: dict[str, Any]) -> Any: ...

    def close(self) -> Any: ...


async def send_overlay(overlay: OverlayHandle | None, command: dict[str, Any]) -> None:
    """Manda una orden al overlay, sea sync o async; si falla, lo deja en el log y sigue."""
    if overlay is None:
        return
    try:
        result = overlay.send(command)
        if inspect.isawaitable(result):
            await result
    except Exception as exc:  # noqa: BLE001 - el overlay es ayuda visual, no bloquea la acción
        logger.warning("hablationx: falló el overlay al mandar %s: %s", command.get("op"), exc)


async def close_overlay(overlay: OverlayHandle | None) -> None:
    if overlay is None:
        return
    try:
        result = overlay.close()
        if inspect.isawaitable(result):
            await result
    except Exception as exc:  # noqa: BLE001 - se cierra igual el resto de la sesión
        logger.warning("hablationx: falló el cierre del overlay: %s", exc)


#: Lo que el overlay le avisa a la sesión cuando su ayudante se murió solo.
LOST = "overlay_lost"


class NullOverlay:
    """Overlay que no dibuja nada; sólo guarda comandos si el test lo pide (`record=True`)."""

    def __init__(self, *, record: bool = False) -> None:
        self._record = record
        self.commands: list[dict[str, Any]] = []

    def send(self, command: dict[str, Any]) -> None:
        if self._record:
            self.commands.append(dict(command))

    def close(self) -> None:
        return None


class SubprocessOverlay:
    """Ayudante GTK3 en un proceso aparte; los comandos son órdenes JSON por stdin."""

    def __init__(self, *, command: list[str] | None = None, helper: Path | None = None) -> None:
        self._command = command or [SYSTEM_PYTHON, "-I", str(helper or HELPER)]
        self._process: subprocess.Popen[str] | None = None
        self._lock = threading.Lock()
        self.disabled = False
        self.errors: list[str] = []
        self._on_input: Callable[[str], None] | None = None

    def set_input_listener(self, listener: Callable[[str], None]) -> None:
        """A quién avisar cuando la persona mueve el mouse o hace clic con la guardia arriba."""
        self._on_input = listener

    def _start(self) -> bool:
        if self.disabled:
            return False
        if self._process is not None and self._process.poll() is None:
            return True
        if not Path(self._command[0]).exists() or not Path(self._command[-1]).exists():
            self.disabled = True
            return False
        env = {**sanitized_child_environment(), "GDK_BACKEND": "x11"}
        try:
            self._process = subprocess.Popen(
                self._command,
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
                text=True,
                env=env,
            )
        except OSError as exc:
            logger.warning("hablationx: no arrancó el overlay: %s", exc)
            self.errors.append(str(exc))
            self.disabled = True
            return False
        threading.Thread(target=self._drain, daemon=True).start()
        return True

    def _drain(self) -> None:
        process = self._process
        if process is None or process.stdout is None:
            return
        try:
            for line in process.stdout:
                if line.strip().startswith("{"):
                    try:
                        message = json.loads(line)
                    except ValueError:
                        continue
                    if message.get("ev") == "user_input" and self._on_input is not None:
                        self._on_input(str(message.get("kind") or "motion"))
                    if message.get("ev") == "error":
                        reason = str(message.get("reason") or "error")
                        logger.warning("hablationx: overlay informó un error: %s", reason)
                        self.errors.append(reason)
        except (OSError, ValueError) as exc:
            logger.warning("hablationx: no pude leer el overlay: %s", exc)
        with self._lock:
            lost = self._process is process and not self.disabled
            if lost:
                self.disabled = True
        if lost:
            # Se murió sin que lo cerráramos: sin la capa no hay cursor de Daimon ni guardia, y mover el mouse ya
            # no corta. La sesión tiene que enterarse (/optimus 17/12).
            logger.warning("hablationx: se cerró el ayudante de la capa (código %s)", process.poll())
            self.errors.append("se cerró el ayudante de la capa")
            if self._on_input is not None:
                self._on_input(LOST)

    def send(self, command: dict[str, Any]) -> None:
        if self.disabled:
            return
        with self._lock:
            if not self._start():
                return
            process = self._process
            if process is None or process.stdin is None:
                return
            try:
                process.stdin.write(json.dumps(command, ensure_ascii=False) + "\n")
                process.stdin.flush()
                return
            except (BrokenPipeError, OSError, ValueError) as exc:
                logger.warning("hablationx: se cortó el overlay: %s", exc)
                self.errors.append("se cerró el ayudante de la capa")
                self.disabled = True
        # Como en `_drain`: sin la capa no hay guardia, y la sesión tiene que enterarse aunque lo note un envío.
        if self._on_input is not None:
            self._on_input(LOST)

    def close(self) -> None:
        with self._lock:
            process, self._process = self._process, None
            self.disabled = True
        if process is None:
            return
        try:
            if process.stdin and not process.stdin.closed:
                process.stdin.write(json.dumps({"op": "stop"}) + "\n")
                process.stdin.flush()
                process.stdin.close()
        except (BrokenPipeError, OSError, ValueError):
            # El ayudante ya no estaba: el pipe igual se cierra, o lo intenta de nuevo el recolector y avisa.
            with contextlib.suppress(BrokenPipeError, OSError, ValueError):
                if process.stdin:
                    process.stdin.close()
        try:
            process.wait(timeout=2)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()
        except OSError as exc:
            logger.warning("hablationx: falló el cierre del overlay: %s", exc)


def default_overlay() -> NullOverlay | SubprocessOverlay:
    """El ayudante gráfico sólo tiene sentido con display; si no, un no-op silencioso."""
    import os

    if os.environ.get("DAIMON_HABLATIONX_OVERLAY", "1") == "0":
        return NullOverlay()
    # El ayudante fuerza GDK_BACKEND=x11: necesita un DISPLAY (X11 o XWayland), no sólo Wayland.
    if sys.platform.startswith("linux") and os.environ.get("DISPLAY"):
        if Path(SYSTEM_PYTHON).exists() and HELPER.exists():
            return SubprocessOverlay()
    return NullOverlay()
