"""misMEM en el teléfono, por la puerta.

La interfaz de misMEM es una página que pide sus archivos (`/viewer/assets/…`, rutas fijas) y su API
(`../api/…`) por su cuenta: esos pedidos no llevan la llave del teléfono (una WebView sólo se la pone al
primero). Por eso:

1. El teléfono pide un **pase de un solo uso** con su llave (`POST /v1/phone/mismem-pass`), que vence
   en un minuto.
2. Abre `/viewer/?pase=…`: la puerta lo canjea por una **cookie** `HttpOnly`, `SameSite=Strict`, de 15
   minutos, que sólo sirve para misMEM, y redirige a `/viewer/`.
3. Con esa cookie, la puerta reenvía a la interfaz local de misMEM (`mismem_viewer_gate`, que pone la
   credencial) **sólo lecturas**: `GET` de `/viewer/…` y `/api/…`. Olvidar (`…/forget`) es borrar y
   queda en la PC: ni pasa ni se ve el botón.
"""

from __future__ import annotations

import re
import secrets
import threading
import time
from collections.abc import Awaitable, Callable, MutableMapping
from typing import Any
from urllib.parse import parse_qs, unquote

import httpx

Scope = MutableMapping[str, Any]
Message = MutableMapping[str, Any]
Receive = Callable[[], Awaitable[Message]]
Send = Callable[[Message], Awaitable[None]]

PASS_PATH = "/v1/phone/mismem-pass"
COOKIE = "daimon_mismem"
PASS_TTL_S = 60.0
SESSION_TTL_S = 15 * 60.0
_MAX_SESSIONS = 32
_ROUTE = re.compile(r"^/(viewer(/[A-Za-z0-9_.\-/]*)?|api/[A-Za-z0-9_.\-/%]+)$")
_PASSED_HEADERS = ("content-type", "cache-control")
# En el teléfono no se olvida nada: el botón de la interfaz (rojo, `text-danger`) no se muestra.
_HIDE_FORGET = b"<style>button.text-danger{display:none!important}</style>"


def is_mismem_path(path: str) -> bool:
    """Si el pedido es de la interfaz de misMEM (y no de la API de Daimon)."""
    return path in ("/viewer", "/viewer/") or path.startswith(("/viewer/", "/api/"))


def _readable(path: str) -> bool:
    decoded = unquote(path)
    parts = decoded.split("/")
    if ".." in parts or "\\" in decoded:
        return False
    if "forget" in parts:
        return False
    return bool(_ROUTE.fullmatch(decoded))


class MismemPasses:
    """Los pases de un solo uso y las sesiones cortas que abren, en memoria (se pierden al reiniciar)."""

    def __init__(self, clock: Callable[[], float] = time.monotonic) -> None:
        self._clock = clock
        self._passes: dict[str, float] = {}
        self._sessions: dict[str, float] = {}
        self._lock = threading.Lock()

    def _sweep(self, now: float) -> None:
        self._passes = {key: until for key, until in self._passes.items() if until > now}
        self._sessions = {key: until for key, until in self._sessions.items() if until > now}

    def issue(self) -> str:
        with self._lock:
            now = self._clock()
            self._sweep(now)
            value = secrets.token_urlsafe(32)
            self._passes[value] = now + PASS_TTL_S
            return value

    def redeem(self, value: str) -> str | None:
        """La sesión nueva, o `None` si el pase no existe, venció o ya se usó."""
        with self._lock:
            now = self._clock()
            self._sweep(now)
            if not value or self._passes.pop(value, None) is None:
                return None
            if len(self._sessions) >= _MAX_SESSIONS:
                # Lo más viejo afuera: nadie junta sesiones abriendo misMEM una y otra vez.
                oldest = min(self._sessions, key=self._sessions.__getitem__)
                del self._sessions[oldest]
            session = secrets.token_urlsafe(32)
            self._sessions[session] = now + SESSION_TTL_S
            return session

    def valid(self, session: str) -> bool:
        with self._lock:
            now = self._clock()
            until = self._sessions.get(session)
            return bool(session) and until is not None and until > now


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


class MismemDoor:
    """La parte de misMEM de la puerta del teléfono: canjea pases y reenvía sólo lecturas."""

    def __init__(
        self, passes: MismemPasses, upstream: str, *, transport: httpx.AsyncBaseTransport | None = None
    ) -> None:
        self.passes = passes
        self.upstream = upstream.rstrip("/")
        self._host = self.upstream.split("://", 1)[-1]
        self._transport = transport

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        path: str = scope.get("path", "")
        method: str = scope.get("method", "GET")
        query = scope.get("query_string", b"").decode("ascii", "replace")
        pase = parse_qs(query).get("pase", [""])[0]

        if path in ("/viewer", "/viewer/") and pase:
            session = self.passes.redeem(pase)
            if session is None:
                await _plain(send, 403, "Ese pase ya se usó o venció: volvé a abrir misMEM desde la app.")
                return
            theme = parse_qs(query).get("theme", [""])[0]
            target = "/viewer/" + (f"?theme={theme}" if theme in ("dark", "light") else "")
            cookie = f"{COOKIE}={session}; HttpOnly; SameSite=Strict; Path=/; Max-Age={int(SESSION_TTL_S)}"
            await _plain(send, 303, "", [(b"location", target.encode()), (b"set-cookie", cookie.encode())])
            return

        if not self.passes.valid(_cookie(scope)):
            await _plain(send, 401, "misMEM se abre desde la app de Daimon.")
            return
        if method != "GET":
            await _plain(send, 405, "Desde el teléfono, misMEM es de lectura: olvidar se hace en la PC.")
            return
        raw_path = scope.get("raw_path", path.encode()).decode("ascii", "replace")
        if not _readable(raw_path):
            await _plain(send, 404, "Eso no se pide desde el teléfono.")
            return

        accept = next((value.decode("latin-1") for key, value in scope.get("headers", []) if key == b"accept"), "*/*")
        url = f"{self.upstream}{raw_path}" + (f"?{query}" if query else "")
        try:
            # Con el `Host` de la interfaz local y sin `Origin`: así la reconoce como suya.
            # Un cliente por pedido: uno compartido queda atado al primer bucle de eventos que lo usó.
            async with httpx.AsyncClient(transport=self._transport, follow_redirects=False, timeout=30) as client:
                answer = await client.get(url, headers={"Host": self._host, "Accept": accept})
        except httpx.HTTPError:
            await _plain(send, 502, "No se pudo hablar con misMEM.")
            return
        body = answer.content
        if answer.headers.get("content-type", "").startswith("text/html"):
            body = body.replace(b"<head>", b"<head>" + _HIDE_FORGET, 1)
        headers = [(name.encode(), answer.headers[name].encode()) for name in _PASSED_HEADERS if name in answer.headers]
        headers += [(b"content-length", str(len(body)).encode()), (b"x-content-type-options", b"nosniff")]
        await send({"type": "http.response.start", "status": answer.status_code, "headers": headers})
        await send({"type": "http.response.body", "body": body})
