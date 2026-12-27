"""Ojos de Hablationx: captura continua lo más rápido posible.

En Linux usa un solo ayudante con el Python del sistema (`helpers/hablationx_portal.py`) que abre
una sesión del portal RemoteDesktop + ScreenCast con el token que Daimon ya tiene guardado y
deja pipelines de GStreamer corriendo: los cuadros llegan solos por stdout mientras el proceso
vive, en vez de pedir una captura nueva por gesto (el cuello de botella del agente anterior).
El mismo ayudante recibe las órdenes de mouse y teclado, así que hay un solo subproceso y un
solo permiso por sesión.

En Windows (o si el portal no está) cae a la captura de `computer_session` con `mss`/PIL.
"""

from __future__ import annotations

import asyncio
import base64
import json
import logging
import os
import sys
import time
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any, Protocol

from ..child_env import sanitized_child_environment
from ..linux_hands import HELPER, SYSTEM_PYTHON, TOKEN_FILE
from .protocol import (
    DEFAULT_JPEG_QUALITY,
    DEFAULT_MAX_FPS,
    DEFAULT_MAX_WIDTH,
    Frame,
    Shot,
    frame_from_shots,
    jpeg_size,
)

logger = logging.getLogger("daimon-host.hablationx")
START_TIMEOUT_S = 180.0
ORDER_TIMEOUT_S = 5.0
CAPTURE_WAIT_S = 5.0
MAX_LINE_BYTES = 32 * 1024 * 1024


class ScreenSource(Protocol):
    """De dónde salen los fotogramas."""

    async def capture(
        self,
        *,
        max_width: int = DEFAULT_MAX_WIDTH,
        quality: int = DEFAULT_JPEG_QUALITY,
        fps: float = DEFAULT_MAX_FPS,
    ) -> Frame: ...

    async def close(self) -> None: ...


class PortalStream:
    """Ayudante de portal persistente: captura continua + manos, por un solo pipe JSON."""

    def __init__(
        self,
        *,
        command: list[str] | None = None,
        max_width: int = DEFAULT_MAX_WIDTH,
        quality: int = DEFAULT_JPEG_QUALITY,
        fps: float = DEFAULT_MAX_FPS,
        token_file: Path | None = None,
    ) -> None:
        self._command = command or [SYSTEM_PYTHON, "-I", str(HELPER), str(token_file or TOKEN_FILE)]
        self.max_width = max_width
        self.quality = quality
        self.fps = fps
        self._process: asyncio.subprocess.Process | None = None
        self._reader: asyncio.Task[Any] | None = None
        self._stderr_reader: asyncio.Task[Any] | None = None
        self._dead_reason: str | None = None
        self._pending: dict[str, asyncio.Future[dict[str, Any]]] = {}
        self._seq = 0
        self._shots: dict[int, Shot] = {}
        self._streams: list[dict[str, Any]] = []
        self._config_sent: tuple[int, int, float] | None = None
        self._frame_event = asyncio.Event()
        self._frame_seq = 0
        self._lock = asyncio.Lock()
        self.errors: list[str] = []

    @property
    def streams(self) -> list[dict[str, Any]]:
        return list(self._streams)

    async def connect(self, *, timeout: float = START_TIMEOUT_S) -> None:
        self._dead_reason = None
        self._process = await asyncio.create_subprocess_exec(
            *self._command,
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
            cwd="/",
            limit=MAX_LINE_BYTES,
            env=sanitized_child_environment(),
        )
        self._reader = asyncio.create_task(self._read_loop())
        self._stderr_reader = asyncio.create_task(self._read_stderr())
        try:
            reply = await self._request(
                {"op": "start", "max_width": self.max_width, "quality": self.quality, "fps": self.fps},
                timeout=timeout,
            )
            if reply.get("ev") != "ready":
                reason = reply.get("reason") or "el portal no abrió la sesión"
                if reason == "declined":
                    reason = "no se aceptó el permiso del sistema"
                elif reason == "no_control":
                    reason = "el permiso se dio sin control: prendé «Permitir la interacción remota»"
                raise RuntimeError(str(reason))
        except Exception:
            await self.close()
            raise
        self._streams = list(reply.get("streams") or [])
        self._config_sent = (self.max_width, self.quality, self.fps)

    async def _read_stderr(self) -> None:
        process = self._process
        if process is None or process.stderr is None:
            return
        try:
            while True:
                line = await process.stderr.readline()
                if not line:
                    break
                logger.warning("hablationx portal: %s", line.decode("utf-8", errors="replace").rstrip())
        except (OSError, ValueError):
            return

    async def _read_loop(self) -> None:
        process = self._process
        if process is None or process.stdout is None:
            return
        try:
            while True:
                try:
                    line = await process.stdout.readline()
                except ValueError as exc:
                    reason = f"el ayudante del portal mandó una línea demasiado grande: {exc}"
                    logger.warning("hablationx: %s", reason)
                    self._dead_reason = reason
                    self.errors.append(reason)
                    break
                if not line:
                    break
                try:
                    msg = json.loads(line)
                except ValueError:
                    continue
                if not isinstance(msg, dict):
                    continue
                kind = msg.get("ev")
                if kind == "frame":
                    try:
                        shot = shot_from_portal(msg, ts=time.monotonic())
                    except (KeyError, TypeError, ValueError):
                        continue
                    self._shots[shot.index] = shot
                    self._frame_seq += 1
                    self._frame_event.set()
                elif kind in ("ok", "error", "ready"):
                    req_id = str(msg.get("id") or "")
                    waiter = self._pending.pop(req_id, None)
                    if waiter is not None and not waiter.done():
                        waiter.set_result(msg)
                    elif kind == "error":
                        reason = str(msg.get("reason") or "error")
                        logger.warning("hablationx: el portal informó: %s", reason)
                        self.errors.append(reason)
        finally:
            if self._dead_reason is None:
                self._dead_reason = "el ayudante del portal se cerró"
            self._frame_event.set()
            for waiter in self._pending.values():
                if not waiter.done():
                    waiter.set_exception(RuntimeError(self._dead_reason))
            self._pending.clear()

    async def _request(self, order: dict[str, Any], *, timeout: float = ORDER_TIMEOUT_S) -> dict[str, Any]:
        process = self._process
        if process is None or process.stdin is None or process.stdout is None:
            raise RuntimeError("el ayudante del portal no está abierto")
        async with self._lock:
            self._seq += 1
            req_id = str(self._seq)
            payload = {**order, "id": req_id}
            waiter: asyncio.Future[dict[str, Any]] = asyncio.get_running_loop().create_future()
            self._pending[req_id] = waiter
            try:
                process.stdin.write((json.dumps(payload) + "\n").encode())
                await process.stdin.drain()
            except (BrokenPipeError, ConnectionResetError) as exc:
                self._pending.pop(req_id, None)
                raise RuntimeError("el ayudante del portal se cerró") from exc
        try:
            reply = await asyncio.wait_for(waiter, timeout=timeout)
        except TimeoutError as exc:
            self._pending.pop(req_id, None)
            raise RuntimeError(f"el portal no contestó en {timeout:.0f}s") from exc
        if reply.get("ev") == "error":
            raise RuntimeError(str(reply.get("reason") or "el portal rechazó la orden"))
        return reply

    async def _configure(self, max_width: int, quality: int, fps: float) -> None:
        wanted = (max_width, quality, fps)
        if self._config_sent == wanted:
            return
        await self._request({"op": "config", "max_width": max_width, "quality": quality, "fps": fps})
        self._config_sent = wanted

    @property
    def dead_reason(self) -> str | None:
        """Por qué el ayudante se cerró para siempre; None mientras anda."""
        return self._dead_reason

    async def capture(
        self,
        *,
        max_width: int = DEFAULT_MAX_WIDTH,
        quality: int = DEFAULT_JPEG_QUALITY,
        fps: float = DEFAULT_MAX_FPS,
    ) -> Frame:
        await self._configure(max_width, quality, fps)
        started = time.monotonic()
        if self._dead_reason is not None:
            raise RuntimeError(self._dead_reason)
        if not self._shots:
            self._frame_event.clear()
            try:
                await asyncio.wait_for(self._frame_event.wait(), timeout=CAPTURE_WAIT_S)
            except TimeoutError as exc:
                raise RuntimeError(self._dead_reason or "el portal no mandó ningún cuadro a tiempo") from exc
        if self._dead_reason is not None:
            raise RuntimeError(self._dead_reason)
        shots = [self._shots[index] for index in sorted(self._shots)]
        ms = (time.monotonic() - started) * 1000
        return frame_from_shots(shots, ts=time.monotonic(), capture_ms=ms)

    async def frames(self) -> AsyncIterator[Frame]:
        """Iterador de cuadros que se actualizan cuando llega uno nuevo (para usos directos)."""
        last_seq = -1
        while True:
            await self._frame_event.wait()
            self._frame_event.clear()
            if self._frame_seq != last_seq:
                last_seq = self._frame_seq
                yield await self.capture(max_width=self.max_width, quality=self.quality, fps=self.fps)

    # --- Manos (mismo pipe que los ojos) ------------------------------------------------

    def _stream_for(self, x: int, y: int) -> tuple[int, float, float]:
        from ..linux_hands import desktop_to_stream

        return desktop_to_stream(int(x), int(y), self._streams)

    async def move_to(self, x: int, y: int) -> None:
        node, sx, sy = self._stream_for(x, y)
        await self._request({"op": "motion", "stream": node, "x": sx, "y": sy})

    async def click(self, x: int, y: int, *, button: str = "left", count: int = 1) -> None:
        node, sx, sy = self._stream_for(x, y)
        button_code = {"left": 272, "right": 273, "middle": 274}.get(button, 272)
        await self._request({"op": "motion", "stream": node, "x": sx, "y": sy})
        for _ in range(max(1, int(count))):
            await self._request({"op": "button", "button": button_code, "down": True})
            await self._request({"op": "button", "button": button_code, "down": False})

    async def drag(self, from_x: int, from_y: int, to_x: int, to_y: int, *, button: str = "left") -> None:
        button_code = {"left": 272, "right": 273, "middle": 274}.get(button, 272)
        await self.move_to(from_x, from_y)
        try:
            await self._request({"op": "button", "button": button_code, "down": True})
            await self.move_to(to_x, to_y)
        finally:
            try:
                await self._request({"op": "button", "button": button_code, "down": False})
            except (RuntimeError, asyncio.CancelledError) as exc:
                logger.warning("hablationx: no pude soltar el botón %s: %s", button, exc)

    async def type_text(self, text: str) -> None:
        from ..linux_hands import keysyms_for_text

        for keysym in keysyms_for_text(text):
            await self._request({"op": "keysym", "keysym": keysym, "down": True})
            await self._request({"op": "keysym", "keysym": keysym, "down": False})

    async def key_combo(self, keys: str, *, repeat: int = 1) -> None:
        from ..linux_hands import keysym_for_name

        names = [part.strip() for part in keys.split("+") if part.strip()]
        keysyms = [keysym_for_name(name) for name in names]
        for _ in range(max(1, int(repeat))):
            pressed: list[int] = []
            try:
                for keysym in keysyms:
                    pressed.append(keysym)
                    await self._request({"op": "keysym", "keysym": keysym, "down": True})
            finally:
                for keysym in reversed(pressed):
                    try:
                        await self._request({"op": "keysym", "keysym": keysym, "down": False})
                    except RuntimeError as exc:
                        logger.warning("hablationx: no pude soltar la tecla %s: %s", keysym, exc)

    async def scroll(self, x: int, y: int, dy: int) -> None:
        if not dy:
            return
        node, sx, sy = self._stream_for(x, y)
        await self._request({"op": "motion", "stream": node, "x": sx, "y": sy})
        # `dy` positivo = hacia abajo (contrato de la herramienta); el portal cuenta positivo = abajo.
        steps = round(dy / 120) or (1 if dy > 0 else -1)
        await self._request({"op": "scroll", "steps": steps})

    async def close(self) -> None:
        process, self._process = self._process, None
        reader, self._reader = self._reader, None
        stderr_reader, self._stderr_reader = self._stderr_reader, None
        if process is not None:
            try:
                if process.stdin and not process.stdin.is_closing():
                    process.stdin.write((json.dumps({"op": "stop"}) + "\n").encode())
                    await process.stdin.drain()
                    process.stdin.close()
            except (BrokenPipeError, ConnectionResetError, OSError) as exc:
                logger.warning("hablationx: no pude pedirle al portal que cierre limpio: %s", exc)
            try:
                await asyncio.wait_for(process.wait(), timeout=3)
            except TimeoutError:
                process.kill()
                await process.wait()
        for task in (reader, stderr_reader):
            if task is not None:
                task.cancel()
                await asyncio.gather(task, return_exceptions=True)


def shot_from_portal(msg: dict[str, Any], *, ts: float) -> Shot:
    """Un mensaje `frame` del ayudante a `Shot` (la imagen puede venir de una pantalla)."""
    jpeg_b64 = str(msg.get("jpeg_b64") or "")
    image_w = int(msg.get("image_w") or 0)
    image_h = int(msg.get("image_h") or 0)
    if image_w > 0 and image_h > 0:
        dims = (image_w, image_h)
    else:
        raw = base64.b64decode(jpeg_b64) if jpeg_b64 else b""
        dims = jpeg_size(raw) or (int(msg.get("w") or 1), int(msg.get("h") or 1))
    return Shot(
        index=int(msg.get("stream") or 0),
        x=int(msg.get("x") or 0),
        y=int(msg.get("y") or 0),
        w=int(msg.get("w") or dims[0]),
        h=int(msg.get("h") or dims[1]),
        image_w=int(dims[0]),
        image_h=int(dims[1]),
        jpeg_b64=jpeg_b64,
        ts=ts,
    )


class ComputerSessionScreenSource:
    """Respaldo multiplataforma: una captura por pedido con el `ComputerSession` de siempre."""

    def __init__(self, max_width: int = DEFAULT_MAX_WIDTH) -> None:
        self.max_width = max_width

    async def capture(
        self,
        *,
        max_width: int = DEFAULT_MAX_WIDTH,
        quality: int = DEFAULT_JPEG_QUALITY,
        fps: float = DEFAULT_MAX_FPS,
    ) -> Frame:
        from ..computer_session import get_computer

        started = time.monotonic()
        jpeg = await asyncio.to_thread(get_computer().screenshot_jpeg, max_width=max_width, quality=quality)
        dims = jpeg_size(jpeg) or (max_width, max_width * 9 // 16)
        shot = Shot(
            index=0,
            x=0,
            y=0,
            w=dims[0],
            h=dims[1],
            image_w=dims[0],
            image_h=dims[1],
            jpeg_b64=base64.b64encode(jpeg).decode("ascii"),
            ts=time.monotonic(),
        )
        return Frame(
            shots=(shot,), ts=time.monotonic(), digest=str(hash(jpeg)), capture_ms=(time.monotonic() - started) * 1000
        )

    async def close(self) -> None:
        return None


class UnavailableSource:
    """Sin pantalla disponible: el bucle sigue funcionando en modo texto y lo dice."""

    def __init__(self, reason: str = "sin captura de pantalla") -> None:
        self.reason = reason

    async def capture(
        self,
        *,
        max_width: int = DEFAULT_MAX_WIDTH,
        quality: int = DEFAULT_JPEG_QUALITY,
        fps: float = DEFAULT_MAX_FPS,
    ) -> Frame:
        raise RuntimeError(self.reason)

    async def close(self) -> None:
        return None


def default_source(
    max_width: int = 1280, quality: int = 82, fps: float = 12.0
) -> PortalStream | ComputerSessionScreenSource:
    """La mejor fuente para esta máquina (el portal si hay sesión gráfica Linux)."""
    if sys.platform.startswith("linux") and (os.environ.get("WAYLAND_DISPLAY") or os.environ.get("DISPLAY")):
        if Path(SYSTEM_PYTHON).exists() and HELPER.exists():
            return PortalStream(max_width=max_width, quality=quality, fps=fps)
    return ComputerSessionScreenSource()
