"""El escritorio en vivo de la computadora de un bot, en el teléfono.

El visor es noVNC, que la computadora sirve en `127.0.0.1:<puerto>` (en esta PC o por el túnel al
servidor): su página pide sus archivos y abre un websocket por su cuenta, sin la llave del teléfono.
Como misMEM (`mismem_door`):

1. El teléfono pide un **pase de un solo uso** con su llave (`POST /v1/phone/screen-pass`, con el
   bot), que vence en un minuto. Ahí la puerta le pregunta a la computadora por su visor.
2. Abre `/pantalla/?pase=…`: la puerta lo canjea por una **cookie** `HttpOnly`, `SameSite=Strict`, de
   15 minutos, atada a ese visor, y redirige a la página de noVNC.
3. Con esa cookie, la puerta reenvía `GET /pantalla/<archivo>` y el websocket `/pantalla/websockify`
   al visor. **Sólo para ver**, salvo que la persona haya tomado el control de esa computadora antes
   de pedir el pase (23/12): ahí la página acepta teclado y mouse, hasta que lo devuelve.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
import re
import secrets
import threading
import time
from collections.abc import Awaitable, Callable, MutableMapping
from dataclasses import dataclass
from typing import Any
from urllib.parse import parse_qs, quote, unquote, urlsplit

import httpx

from .rfb_view_only import RfbViolation, ViewOnlyFilter

Scope = MutableMapping[str, Any]
Message = MutableMapping[str, Any]
Receive = Callable[[], Awaitable[Message]]
Send = Callable[[Message], Awaitable[None]]

PASS_PATH = "/v1/phone/screen-pass"
PREFIX = "/pantalla"
COOKIE = "daimon_pantalla"
PASS_TTL_S = 60.0
SESSION_TTL_S = 15 * 60.0
_MAX_SESSIONS = 16
# Los archivos de noVNC: nombres simples, sin subir de carpeta.
_ASSET = re.compile(r"^/[A-Za-z0-9_.\-/]+$")
_PASSED_HEADERS = ("content-type", "cache-control")
_log = logging.getLogger(__name__)


@dataclass(frozen=True)
class Screen:
    """Un visor abierto: dónde está y su clave (la de VNC, la misma que usa el escritorio)."""

    bot_id: str
    upstream: str  # http://127.0.0.1:<puerto>
    password: str
    # El pase se pidió con el control tomado: su página puede usar teclado y mouse.
    control: bool = False


def screen_from_viewer_url(bot_id: str, url: str, *, control: bool = False) -> Screen:
    """Lo que hace falta de la dirección que arma `Computadoras.visor`."""
    parts = urlsplit(url)
    if parts.scheme != "http" or parts.hostname not in ("127.0.0.1", "localhost") or not parts.port:
        raise ValueError("el visor no es local")
    password = parse_qs(parts.query).get("password", [""])[0]
    return Screen(bot_id=bot_id, upstream=f"http://127.0.0.1:{parts.port}", password=password, control=control)


class ScreenPasses:
    """Pases de un solo uso y las sesiones cortas que abren, en memoria (se pierden al reiniciar)."""

    def __init__(self, clock: Callable[[], float] = time.monotonic) -> None:
        self._clock = clock
        self._passes: dict[str, tuple[float, Screen]] = {}
        self._sessions: dict[str, tuple[float, Screen]] = {}
        self._lock = threading.Lock()

    def _sweep(self, now: float) -> None:
        self._passes = {k: v for k, v in self._passes.items() if v[0] > now}
        self._sessions = {k: v for k, v in self._sessions.items() if v[0] > now}

    def issue(self, screen: Screen) -> str:
        with self._lock:
            now = self._clock()
            self._sweep(now)
            value = secrets.token_urlsafe(32)
            self._passes[value] = (now + PASS_TTL_S, screen)
            return value

    def redeem(self, value: str) -> tuple[str, Screen] | None:
        """(sesión, visor), o `None` si el pase no existe, venció o ya se usó."""
        with self._lock:
            now = self._clock()
            self._sweep(now)
            found = self._passes.pop(value, None) if value else None
            if found is None:
                return None
            if len(self._sessions) >= _MAX_SESSIONS:
                oldest = min(self._sessions, key=lambda key: self._sessions[key][0])
                del self._sessions[oldest]
            session = secrets.token_urlsafe(32)
            self._sessions[session] = (now + SESSION_TTL_S, found[1])
            return session, found[1]

    def screen(self, session: str) -> Screen | None:
        with self._lock:
            found = self._sessions.get(session) if session else None
            if found is None or found[0] <= self._clock():
                return None
            return found[1]


def is_screen_path(path: str) -> bool:
    return path == PREFIX or path.startswith(PREFIX + "/")


def _cookie(scope: Scope) -> str:
    for key, value in scope.get("headers", []):
        if key == b"cookie":
            for part in value.decode("latin-1").split(";"):
                name, _, content = part.strip().partition("=")
                if name == COOKIE:
                    return content
    return ""


async def _plain(send: Send, status: int, text: str, headers: list[tuple[bytes, bytes]] | None = None) -> None:
    body = text.encode("utf-8")
    await send(
        {
            "type": "http.response.start",
            "status": status,
            "headers": [
                (b"content-type", b"text/plain; charset=utf-8"),
                (b"content-length", str(len(body)).encode()),
                *(headers or []),
            ],
        }
    )
    await send({"type": "http.response.body", "body": body})


def viewer_page(screen: Screen) -> str:
    """La página de noVNC por la puerta, a escala y con el websocket por `/pantalla/`."""
    return (
        f"{PREFIX}/vnc.html?autoconnect=1&resize=scale&reconnect=1&show_dot=1&view_only={0 if screen.control else 1}"
        f"&path={quote(PREFIX.lstrip('/') + '/websockify')}&password={quote(screen.password)}"
    )


class ScreenDoor:
    """La parte del escritorio en vivo de la puerta del teléfono."""

    def __init__(
        self,
        passes: ScreenPasses,
        *,
        transport: httpx.AsyncBaseTransport | None = None,
        connect: Callable[..., Any] | None = None,
        controls: Callable[[str], bool] | None = None,
    ) -> None:
        self.passes = passes
        # Si la persona tiene tomada la computadora de ese bot; sin esto, siempre es sólo ver.
        self.controls = controls or (lambda _bot_id: False)
        self._transport = transport
        self._connect = connect

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] == "websocket":
            await self._websocket(scope, receive, send)
            return
        path: str = scope.get("path", "")
        query = scope.get("query_string", b"").decode("ascii", "replace")
        pase = parse_qs(query).get("pase", [""])[0]
        if path in (PREFIX, PREFIX + "/") and pase:
            opened = self.passes.redeem(pase)
            if opened is None:
                await _plain(send, 403, "Ese pase ya se usó o venció: volvé a abrir el escritorio desde la app.")
                return
            session, screen = opened
            cookie = f"{COOKIE}={session}; HttpOnly; SameSite=Strict; Path={PREFIX}/; Max-Age={int(SESSION_TTL_S)}"
            location = viewer_page(screen).encode()
            await _plain(send, 303, "", [(b"location", location), (b"set-cookie", cookie.encode())])
            return

        screen = self.passes.screen(_cookie(scope))
        if screen is None:
            await _plain(send, 401, "El escritorio del bot se abre desde la app de Daimon.")
            return
        if scope.get("method", "GET") != "GET":
            await _plain(send, 405, "Desde el teléfono, el escritorio es para ver.")
            return
        raw = scope.get("raw_path", path.encode()).decode("ascii", "replace")
        asset = unquote(raw[len(PREFIX) :])
        if not _ASSET.fullmatch(asset) or ".." in asset.split("/"):
            await _plain(send, 404, "Eso no se pide desde el teléfono.")
            return
        try:
            async with httpx.AsyncClient(transport=self._transport, follow_redirects=False, timeout=30) as client:
                answer = await client.get(f"{screen.upstream}{asset}" + (f"?{query}" if query else ""))
        except httpx.HTTPError as exc:
            _log.warning("pantalla del bot %s: el visor no contestó %s: %s", screen.bot_id, asset, exc)
            await _plain(send, 502, "No se pudo hablar con la computadora del bot.")
            return
        body = answer.content
        headers = [(n.encode(), answer.headers[n].encode()) for n in _PASSED_HEADERS if n in answer.headers]
        headers += [(b"content-length", str(len(body)).encode()), (b"x-content-type-options", b"nosniff")]
        await send({"type": "http.response.start", "status": answer.status_code, "headers": headers})
        await send({"type": "http.response.body", "body": body})

    async def _websocket(self, scope: Scope, receive: Receive, send: Send) -> None:
        """El websocket de noVNC, de punta a punta, mientras dure la sesión."""
        screen = self.passes.screen(_cookie(scope))
        first = await receive()
        if first["type"] != "websocket.connect" or screen is None or scope.get("path") != f"{PREFIX}/websockify":
            await send({"type": "websocket.close", "code": 1008})
            return
        protocols = list(scope.get("subprotocols") or [])
        connect = self._connect
        if connect is None:
            from websockets.asyncio.client import connect as ws_connect

            connect = ws_connect
        url = "ws://" + screen.upstream.split("://", 1)[1] + "/websockify"
        try:
            upstream = await connect(url, subprotocols=protocols or None, max_size=None, open_timeout=10)
        except (OSError, TimeoutError, ValueError) as exc:
            # Sin visor no hay escritorio: se cierra y noVNC lo dice en la página.
            _log.warning("pantalla del bot %s: no se pudo abrir el visor: %s", screen.bot_id, exc)
            await send({"type": "websocket.close", "code": 1011})
            return
        await send({"type": "websocket.accept", "subprotocol": getattr(upstream, "subprotocol", None)})

        async def phone_to_screen() -> None:
            # Sólo ver, en la puerta: teclado, mouse y portapapeles no llegan al escritorio (`rfb_view_only`)
            # salvo por un pase pedido con el control tomado, y mientras lo siga teniendo la persona.
            view_only = ViewOnlyFilter(lambda: screen.control and self.controls(screen.bot_id))
            while True:
                message = await receive()
                if message["type"] == "websocket.disconnect":
                    return
                data = message.get("bytes")
                if data is None:
                    raise RfbViolation("el visor manda RFB en binario, no texto")
                allowed = view_only.feed(data)
                if allowed:
                    await upstream.send(allowed)

        async def screen_to_phone() -> None:
            async for data in upstream:
                if isinstance(data, bytes):
                    await send({"type": "websocket.send", "bytes": data})
                else:
                    await send({"type": "websocket.send", "text": data})

        tasks = [asyncio.ensure_future(phone_to_screen()), asyncio.ensure_future(screen_to_phone())]
        try:
            done, _ = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
            for task in done:
                # Por qué se cortó, si no fue un cierre normal de alguno de los dos lados.
                if not task.cancelled() and task.exception() is not None:
                    _log.warning("pantalla del bot %s: se cortó: %s", screen.bot_id, task.exception())
        finally:
            for task in tasks:
                task.cancel()
            try:
                # `wait` y no `gather`: si cancelan en este instante, `gather` levanta otra cancelación y no la que llegó.
                await asyncio.wait(tasks)
            finally:
                await upstream.close()
            # Si el teléfono ya se fue, no hay a quién avisarle que se cerró.
            with contextlib.suppress(RuntimeError, OSError):
                await send({"type": "websocket.close", "code": 1000})
