"""Las manos afuera en Linux: teclado y puntero por el portal `RemoteDesktop` (spec D2).

El sistema muestra su diálogo de permiso la primera vez y lo recuerda; `/dev/uinput`
quedó descartado justamente porque anda sin preguntar. La sesión del portal la tiene
abierta un ayudante con el Python del sistema (`helpers/hablationx_portal.py`, PyGObject):
el host no suma dependencias. Con el mismo permiso el ayudante también saca cuadros de
las pantallas, que son los ojos cuando la ventana no da accesibilidad (Electron).

El portal habla por pantalla: un clic es (pantalla, x, y) relativo a esa pantalla. Los
controles de AT-SPI vienen en coordenadas del escritorio; `desktop_to_stream` traduce.
"""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
from pathlib import Path
from typing import Any

SYSTEM_PYTHON = "/usr/bin/python3"
# Un solo ayudante del portal para las manos del acompañante y para Hablationx (17/12): misma sesión,
# mismo permiso guardado. Las manos lo abren sin transmisión y piden cuadros sueltos con `frame`.
HELPER = Path(__file__).resolve().parent / "helpers" / "hablationx_portal.py"
# Cuatro pantallas 4K en JPEG con base64 entran de sobra.
MAX_REPLY_BYTES = 32 * 1024 * 1024
TOKEN_FILE = Path.home() / ".config" / "daimon" / "remote-desktop.token"
#: Lo que se espera a la persona frente al diálogo del sistema, y a cada orden después.
START_TIMEOUT_S = 180.0
logger = logging.getLogger("daimon-host.linux_hands")
ORDER_TIMEOUT_S = 10.0
BTN_LEFT = 272

_NAMED_KEYS = {
    "enter": 0xFF0D,
    "return": 0xFF0D,
    "tab": 0xFF09,
    "esc": 0xFF1B,
    "escape": 0xFF1B,
    "backspace": 0xFF08,
    "delete": 0xFFFF,
    "up": 0xFF52,
    "down": 0xFF54,
    "left": 0xFF51,
    "right": 0xFF53,
    "home": 0xFF50,
    "end": 0xFF57,
    "pageup": 0xFF55,
    "pagedown": 0xFF56,
    "space": 0x20,
    "ctrl": 0xFFE3,
    "control": 0xFFE3,
    "alt": 0xFFE9,
    "shift": 0xFFE1,
    "super": 0xFFEB,
    "win": 0xFFEB,
    **{f"f{n}": 0xFFBE + n - 1 for n in range(1, 13)},
}


class HandsUnavailable(RuntimeError):
    """Las manos no están: el permiso no se dio, o el ayudante se cayó."""


def desktop_to_stream(x: int, y: int, streams: list[dict[str, Any]]) -> tuple[int, float, float]:
    """De coordenadas del escritorio a (pantalla, x, y) relativos a esa pantalla."""
    for stream in streams:
        if stream["x"] <= x < stream["x"] + stream["w"] and stream["y"] <= y < stream["y"] + stream["h"]:
            return stream["node"], float(x - stream["x"]), float(y - stream["y"])
    raise ValueError(f"el punto ({x}, {y}) no cae en ninguna pantalla compartida")


def keysyms_for_text(text: str) -> list[int]:
    """Un keysym por carácter: latin-1 directo, el resto como keysym Unicode (0x01000000 + código)."""
    return [ord(ch) if ord(ch) < 0x100 else 0x01000000 + ord(ch) for ch in text]


def keysym_for_name(name: str) -> int:
    """El keysym de una tecla con nombre (enter, ctrl, f5...) o de un solo carácter."""
    key = name.strip().lower()
    if key in _NAMED_KEYS:
        return _NAMED_KEYS[key]
    if len(name.strip()) == 1:
        return keysyms_for_text(name.strip())[0]
    raise ValueError(f"no conozco la tecla «{name}»")


class PortalHands:
    """Una sesión del portal, abierta por el ayudante mientras dura la corrida."""

    def __init__(self, command: list[str] | None = None) -> None:
        self._command = command or [SYSTEM_PYTHON, "-I", str(HELPER), str(TOKEN_FILE)]
        self._process: asyncio.subprocess.Process | None = None
        self.streams: list[dict[str, Any]] = []
        # Cada orden lleva su id y de a una: una respuesta tardía no se la lleva la orden siguiente.
        self._next_id = 0
        self._order_lock = asyncio.Lock()

    async def start(self) -> None:
        """Abre la sesión; la primera vez el sistema le pregunta a la persona."""
        try:
            self._process = await asyncio.create_subprocess_exec(
                *self._command,
                stdin=asyncio.subprocess.PIPE,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.DEVNULL,
                cwd="/",
                # Un cuadro de una pantalla real son cientos de KB en una sola línea: con los 64 KB de
                # asyncio por defecto `frame()` fallaba siempre en un escritorio de verdad (17/12).
                limit=MAX_REPLY_BYTES,
            )
        except OSError as exc:
            raise HandsUnavailable(f"no arrancó el ayudante de las manos: {exc}") from exc
        reply = await self._order({"op": "start", "stream": False}, timeout=START_TIMEOUT_S)
        if reply.get("ev") != "ready":
            reason = reply.get("reason") or "el sistema no abrió la sesión"
            if reason == "declined":
                reason = "no se aceptó el permiso del sistema"
            elif reason == "no_control":
                # GNOME 50 trae ese interruptor apagado: aceptado así, sólo se comparte la pantalla.
                reason = "el permiso se dio sin control: en el diálogo de GNOME prendé «Permitir la interacción remota»"
            raise HandsUnavailable(reason)
        self.streams = list(reply.get("streams") or [])

    async def click(self, x: int, y: int) -> None:
        try:
            node, sx, sy = desktop_to_stream(x, y, self.streams)
        except ValueError as exc:
            raise HandsUnavailable(str(exc)) from exc
        await self._ok({"op": "motion", "stream": node, "x": sx, "y": sy})
        await self._ok({"op": "button", "button": BTN_LEFT, "down": True})
        await self._ok({"op": "button", "button": BTN_LEFT, "down": False})

    async def type_text(self, text: str) -> None:
        for keysym in keysyms_for_text(text):
            await self._ok({"op": "keysym", "keysym": keysym, "down": True})
            await self._ok({"op": "keysym", "keysym": keysym, "down": False})

    async def key(self, name: str) -> None:
        await self.hotkey([name])

    async def hotkey(self, names: list[str]) -> None:
        keysyms = [keysym_for_name(name) for name in names]
        pressed: list[int] = []
        try:
            for keysym in keysyms:
                await self._ok({"op": "keysym", "keysym": keysym, "down": True})
                pressed.append(keysym)
        except HandsUnavailable:
            # Lo apretado no queda apretado en el compositor (Ctrl pegado) si una tecla falla.
            for keysym in reversed(pressed):
                with contextlib.suppress(HandsUnavailable):
                    await self._ok({"op": "keysym", "keysym": keysym, "down": False})
            raise
        for keysym in reversed(pressed):
            await self._ok({"op": "keysym", "keysym": keysym, "down": False})

    async def scroll(self, dy: int) -> None:
        """`dy` como en el agente (negativo = abajo); el portal cuenta pasos (positivo = abajo)."""
        steps = -round(dy / 120) or (-1 if dy > 0 else 1)
        await self._ok({"op": "scroll", "steps": steps})

    async def frame(self, max_width: int = 1280) -> list[dict[str, Any]]:
        """Un cuadro de cada pantalla compartida, con su lugar en el escritorio."""
        reply = await self._order({"op": "frame", "max_width": max_width}, timeout=30.0)
        if reply.get("ev") != "frame":
            raise HandsUnavailable(reply.get("reason") or "no se pudo sacar el cuadro")
        return list(reply.get("shots") or [])

    async def close(self) -> None:
        process, self._process = self._process, None
        if process is None:
            return
        if process.stdin and not process.stdin.is_closing():
            process.stdin.close()
        try:
            await asyncio.wait_for(process.wait(), timeout=5)
        except TimeoutError:
            process.kill()
            await process.wait()

    async def _ok(self, order: dict[str, Any]) -> None:
        reply = await self._order(order, timeout=ORDER_TIMEOUT_S)
        if reply.get("ev") != "ok":
            raise HandsUnavailable(reply.get("reason") or f"el sistema rechazó {order['op']}")

    async def _order(self, order: dict[str, Any], *, timeout: float) -> dict[str, Any]:
        process = self._process
        if process is None or process.stdin is None or process.stdout is None:
            raise HandsUnavailable("las manos no están abiertas")
        async with self._order_lock:
            self._next_id += 1
            order_id = str(self._next_id)
            try:
                process.stdin.write((json.dumps({**order, "id": order_id}) + "\n").encode())
                await process.stdin.drain()
                return await asyncio.wait_for(self._reply_for(process, order_id), timeout=timeout)
            except (BrokenPipeError, ConnectionResetError) as exc:
                raise HandsUnavailable("el ayudante de las manos se cerró") from exc
            except TimeoutError as exc:
                raise HandsUnavailable(f"el ayudante de las manos no contestó en {timeout:.0f}s") from exc

    @staticmethod
    async def _reply_for(process: asyncio.subprocess.Process, order_id: str) -> dict[str, Any]:
        """La respuesta de esta orden; las de órdenes que ya vencieron se descartan."""
        assert process.stdout is not None
        while True:
            line = await process.stdout.readline()
            if not line:
                raise HandsUnavailable("el ayudante de las manos se cerró")
            try:
                reply = json.loads(line)
            except ValueError as exc:
                raise HandsUnavailable("el ayudante de las manos contestó algo ilegible") from exc
            if not isinstance(reply, dict):
                return {}
            # Sin id es un error general del ayudante (una orden ilegible): vale para esta.
            if reply.get("id") in (None, order_id):
                return reply
            logger.warning("manos: descarto la respuesta tardía de la orden %s", reply.get("id"))
