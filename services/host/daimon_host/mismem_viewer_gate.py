"""La interfaz real de misMEM dentro de Daimon, con la clave puesta por el host.

Corre en su propio puerto de loopback y no bajo el host: la interfaz pide
``/viewer/assets`` y ``../api`` con rutas fijas, y con un origen propio un fallo
suyo no alcanza al resto de la API de Daimon. Puede escribir en la memoria, así
que quien no sea la propia interfaz no pasa: misMEM sólo ve el ``Origin`` que le
pone esta puerta, y por eso ella tiene que ser la que controle el de verdad.
"""

from __future__ import annotations

import logging
import os
import re
import threading
from collections.abc import Sequence
from typing import Protocol
from urllib.parse import unquote, urlsplit

import httpx
from starlette.applications import Starlette
from starlette.requests import Request
from starlette.responses import JSONResponse, Response
from starlette.routing import Route

from .origins import ALLOWED_ORIGINS

__all__ = ["build_mismem_viewer_gate", "mismem_viewer_port", "start_mismem_viewer_gate"]

logger = logging.getLogger(__name__)

DEFAULT_PORT = 8183
# El mismo tope que aplica misMEM a sus acciones (engine/src/http/viewer/actions.ts).
MAX_BODY_BYTES = 256 * 1024
_LOCAL_HOSTS = ("127.0.0.1", "localhost")
_RESPONSE_HEADERS = ("content-type", "cache-control", "referrer-policy")
_FRAME_ANCESTORS = re.compile(r"frame-ancestors[^;]*")

# Dentro de Daimon el tema lo elige Daimon: la interfaz de misMEM no muestra su selector ni su botón de salir, y sigue
# el que le pasan. Va por acá y no en misMEM porque el servidor puede estar en cualquier versión.
_EMBED_PATH = "/viewer/daimon-embed.js"
_EMBED_TAGS = (
    f'<script src="{_EMBED_PATH}"></script>'
    '<style>[role="group"][aria-label="Tema"]{display:none}'
    # La sesión la pone el host: salir desde adentro de Daimon no tiene sentido.
    'button[aria-label="Salir"]{display:none}</style>'
).encode()
_EMBED_SCRIPT = """(function () {
  var KEY = "mismem-theme";
  var root = document.documentElement;
  var valid = function (t) { return t === "dark" || t === "light"; };
  var wanted = new URLSearchParams(location.search).get("theme");
  if (!valid(wanted)) wanted = null;
  function apply() {
    if (!wanted) return;
    try { localStorage.setItem(KEY, wanted); } catch (e) { /* sin almacenamiento alcanza con pintarlo */ }
    if (root.getAttribute("data-theme") !== wanted) root.setAttribute("data-theme", wanted);
  }
  apply();
  // La interfaz pinta su propio tema al arrancar: si difiere, gana el de Daimon.
  new MutationObserver(apply).observe(root, { attributes: true, attributeFilter: ["data-theme"] });
  addEventListener("message", function (event) {
    var data = event.data;
    if (event.source !== window.parent || !data || data.type !== "daimon-theme" || !valid(data.theme)) return;
    wanted = data.theme;
    apply();
  });
})();
"""


class _Mismem(Protocol):
    url: str
    auth: str

    @property
    def enabled(self) -> bool: ...


def mismem_viewer_port() -> int:
    return int(os.environ.get("DAIMON_MISMEM_VIEWER_PORT", DEFAULT_PORT))


def _error(status: int, message: str) -> JSONResponse:
    return JSONResponse({"error": message}, status_code=status)


def _routable(raw_path: str) -> bool:
    """Sólo la interfaz y su API; ``/mcp`` tiene otra clave de uso y no se publica."""
    decoded = unquote(raw_path).replace("\\", "/")
    if ".." in decoded.split("/"):
        return False
    return decoded in ("/viewer", "/viewer/") or decoded.startswith(("/viewer/", "/api/"))


def _reframe(csp: str, ancestors: Sequence[str]) -> str:
    return _FRAME_ANCESTORS.sub("frame-ancestors " + " ".join(ancestors), csp)


def build_mismem_viewer_gate(
    mismem: _Mismem,
    *,
    port: int,
    transport: httpx.AsyncBaseTransport | None = None,
) -> Starlette:
    own_hosts = {f"{host}:{port}" for host in _LOCAL_HOSTS}
    client = httpx.AsyncClient(transport=transport, follow_redirects=False, timeout=60)

    async def gate(request: Request) -> Response:
        host = request.headers.get("host", "")
        if host not in own_hosts:
            return _error(403, "host ajeno")
        raw_path = request.scope.get("raw_path", b"").decode("ascii", "replace")
        if not _routable(raw_path):
            return _error(404, "no está publicado")

        if raw_path == _EMBED_PATH:
            return Response(_EMBED_SCRIPT, media_type="text/javascript; charset=utf-8")

        origin = request.headers.get("origin")
        own_origin = f"http://{host}"
        is_api = raw_path.startswith("/api/")
        if is_api and request.headers.get("sec-fetch-site") not in (None, "same-origin"):
            return _error(403, "origen ajeno")
        if origin is not None and origin != own_origin:
            return _error(403, "origen ajeno")

        if not mismem.enabled:
            return _error(503, "misMEM no está configurado en este host")
        upstream = urlsplit(mismem.url)
        upstream_origin = f"{upstream.scheme}://{upstream.netloc}"
        headers = {
            "Authorization": mismem.auth,
            "Accept": request.headers.get("accept", "*/*"),
            "User-Agent": "daimon-host",
        }
        body = b""
        if request.method == "POST":
            if not is_api:
                return _error(405, "método no permitido")
            if origin != own_origin:
                return _error(403, "falta el origen de la interfaz")
            content_type = request.headers.get("content-type", "")
            if not content_type.lower().startswith("application/json"):
                return _error(415, "las acciones llevan application/json")
            body = await request.body()
            if len(body) > MAX_BODY_BYTES:
                return _error(413, "cuerpo demasiado grande")
            headers["Content-Type"] = content_type
            headers["Origin"] = upstream_origin

        query = request.scope.get("query_string", b"").decode("ascii", "replace")
        url = f"{upstream_origin}{raw_path}" + (f"?{query}" if query else "")
        try:
            answer = await client.request(request.method, url, headers=headers, content=body)
        except httpx.HTTPError as exc:
            logger.warning("misMEM viewer gate: %s", type(exc).__name__)
            return _error(502, "no se pudo hablar con misMEM")
        if answer.status_code in (401, 403):
            return _error(503, "misMEM rechazó la credencial del host")
        if answer.is_redirect:
            return _error(502, "misMEM respondió con una redirección")

        passed = {name: answer.headers[name] for name in _RESPONSE_HEADERS if name in answer.headers}
        passed["x-content-type-options"] = "nosniff"
        if "content-security-policy" in answer.headers:
            passed["content-security-policy"] = _reframe(answer.headers["content-security-policy"], ALLOWED_ORIGINS)
        content = answer.content
        if answer.headers.get("content-type", "").startswith("text/html"):
            content = content.replace(b"<head>", b"<head>" + _EMBED_TAGS, 1)
        return Response(content, status_code=answer.status_code, headers=passed)

    return Starlette(routes=[Route("/{path:path}", gate, methods=["GET", "POST"])])


def start_mismem_viewer_gate(mismem: _Mismem) -> None:
    """Levanta la puerta en un hilo: muere con el host y no necesita servicio propio."""
    import uvicorn

    port = mismem_viewer_port()
    config = uvicorn.Config(
        build_mismem_viewer_gate(mismem, port=port),
        host="127.0.0.1",
        port=port,
        log_level="warning",
        access_log=False,
    )
    threading.Thread(target=uvicorn.Server(config).run, name="mismem-viewer-gate", daemon=True).start()
