"""D-Control dentro de Daimon, con el token puesto por el host y sin más poder que leer y proponer.

Corre en su propio puerto de loopback (como la puerta de misMEM): D-Control pide sus assets con
rutas fijas y, con un origen propio, un fallo suyo no alcanza al resto de la API de Daimon.

Es seguridad pura. El navegador (la web de D-Control embebida en Daimon) nunca ve el token: esta
puerta lo pone en cada pedido y descarta cualquier ``Authorization``/``Cookie`` que traiga el
navegador. Sólo deja pasar:

- ``GET``/``HEAD`` a todo salvo el login, ``/mcp``, ``/api/agent`` y ``/api/ops``; y
- ``POST /api/proposals`` exacto (proponer una acción; aprobar sigue siendo de D-Control).

Los loggers ``httpx``/``httpcore`` se suben a WARNING porque en INFO/DEBUG registran la URL de
D-Control (y su host), que no debe llegar a ningún log.

El tema no se inyecta acá: la web de D-Control lo entiende sola (``?theme=`` y ``postMessage``).
"""

from __future__ import annotations

import http.cookiejar
import logging
import os
import re
import socket
import threading
from collections.abc import Callable
from urllib.parse import unquote

import httpx
from starlette.applications import Starlette
from starlette.requests import ClientDisconnect, Request
from starlette.responses import JSONResponse, Response
from starlette.routing import Route

from .d_control_client import DControlConfig, load_d_control_config
from .origins import ALLOWED_ORIGINS

__all__ = ["build_d_control_gate", "d_control_port", "start_d_control_gate"]

logger = logging.getLogger(__name__)

DEFAULT_PORT = 8184
MAX_BODY_BYTES = 64 * 1024
UPSTREAM_TIMEOUT = 30.0
_LOCAL_HOSTS = ("127.0.0.1", "localhost")
_READ_METHODS = ("GET", "HEAD")
_ALL_METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]
# Lo único que se le pasa al navegador de la respuesta de D-Control (sin Set-Cookie, sin Location...).
_RESPONSE_HEADERS = ("content-type", "cache-control", "etag", "last-modified")
# Lo único que se le pasa a D-Control del pedido del navegador (el resto, incluidos Cookie, Origin,
# Referer y X-Forwarded-*, se descarta).
_REQUEST_HEADERS = ("accept", "accept-language", "if-none-match", "if-modified-since")
_FRAME_ANCESTORS = re.compile(r"frame-ancestors[^;]*")
_PROPOSALS = "/api/proposals"
_FORBIDDEN_PREFIXES = ("/api/auth/login", "/api/auth/totp", "/api/auth/logout", "/mcp", "/api/agent", "/api/ops")
_CONTROL_CHARS = re.compile(r"[\x00-\x1f\x7f;]")
_NOT_ALLOWED = "No permitido desde Daimon"


def d_control_port() -> int:
    return int(os.environ.get("DAIMON_D_CONTROL_PORT", DEFAULT_PORT))


def _error(status: int, message: str) -> JSONResponse:
    return JSONResponse({"message": message}, status_code=status)


def _normalized(raw_path: str) -> str | None:
    """La ruta como la vería D-Control tras decodificar; ``None`` si trae trampas de recorrido."""
    decoded = raw_path
    for _ in range(3):  # %252f y parecidos: se decodifica hasta que no cambie
        again = unquote(decoded)
        if again == decoded:
            break
        decoded = again
    if _CONTROL_CHARS.search(decoded):
        return None
    parts = [part for part in decoded.replace("\\", "/").split("/") if part]
    if "." in parts or ".." in parts:
        return None
    return "/" + "/".join(parts).lower()


def _forbidden_path(path: str) -> bool:
    return path.startswith(_FORBIDDEN_PREFIXES)


def _reframe(csp: str | None, ancestors: str) -> str:
    """Que sólo Daimon pueda embeber la página; sin CSP de D-Control igual se pone la directiva."""
    if not csp:
        return ancestors
    if _FRAME_ANCESTORS.search(csp):
        return _FRAME_ANCESTORS.sub(ancestors, csp)
    return f"{csp.rstrip('; ')}; {ancestors}"


def build_d_control_gate(
    get_config: Callable[[], DControlConfig],
    *,
    port: int,
    transport: httpx.AsyncBaseTransport | None = None,
) -> Starlette:
    own_hosts = {f"{host}:{port}" for host in _LOCAL_HOSTS}
    allowed_origins = {f"http://{host}" for host in own_hosts} | set(ALLOWED_ORIGINS)
    ancestors = "frame-ancestors 'self' " + " ".join(ALLOWED_ORIGINS)
    # httpx registra "HTTP Request: GET <url>" en INFO: la URL de D-Control no debe llegar a ningún log.
    for noisy in ("httpx", "httpcore"):
        logging.getLogger(noisy).setLevel(logging.WARNING)
    # Sin cookies: un Set-Cookie de D-Control no debe volver en pedidos de otros clientes.
    no_cookies = http.cookiejar.CookieJar(policy=http.cookiejar.DefaultCookiePolicy(allowed_domains=[]))
    client = httpx.AsyncClient(
        transport=transport, follow_redirects=False, timeout=UPSTREAM_TIMEOUT, cookies=no_cookies
    )

    async def gate(request: Request) -> Response:
        host = request.headers.get("host", "")
        if host not in own_hosts:
            return _error(403, "host ajeno")
        raw_path = request.scope.get("raw_path", b"").decode("ascii", "replace") or request.url.path
        if not raw_path.startswith("/"):  # "@evil.com/x" cambiaría el host al armar la URL
            return _error(403, _NOT_ALLOWED)
        path = _normalized(raw_path)
        method = request.method
        if path is None or _forbidden_path(path):
            return _error(403, _NOT_ALLOWED)
        is_proposal = method == "POST" and raw_path == _PROPOSALS
        if method not in _READ_METHODS and not is_proposal:
            return _error(403, _NOT_ALLOWED)

        origin = request.headers.get("origin")
        if origin is not None and origin not in allowed_origins:
            return _error(403, "origen ajeno")
        is_api = path.startswith("/api/")
        if is_api and request.headers.get("sec-fetch-site") not in (None, "same-origin") and origin is None:
            return _error(403, "origen ajeno")
        if is_proposal and origin is None:
            return _error(403, "falta el origen de la interfaz")

        config = get_config()
        if not config.enabled:
            return _error(503, "D-Control no está configurado en este host")

        headers = {name: request.headers[name] for name in _REQUEST_HEADERS if name in request.headers}
        headers["Authorization"] = f"Bearer {config.token}"
        headers["User-Agent"] = "daimon-host"
        body = b""
        if is_proposal:
            content_type = request.headers.get("content-type", "")
            if not content_type.lower().startswith("application/json"):
                return _error(415, "las propuestas llevan application/json")
            declared = request.headers.get("content-length", "")
            if declared.isdigit() and int(declared) > MAX_BODY_BYTES:
                return _error(413, "cuerpo demasiado grande")
            chunks: list[bytes] = []
            size = 0
            try:
                async for chunk in request.stream():
                    size += len(chunk)
                    if size > MAX_BODY_BYTES:
                        return _error(413, "cuerpo demasiado grande")
                    chunks.append(chunk)
            except ClientDisconnect:
                return _error(400, "pedido interrumpido")
            body = b"".join(chunks)
            headers["Content-Type"] = content_type

        query = "" if is_proposal else request.scope.get("query_string", b"").decode("ascii", "replace")
        url = f"{config.url}{raw_path}" + (f"?{query}" if query else "")
        try:
            answer = await client.request(method, url, headers=headers, content=body or None)
        except httpx.HTTPError as exc:
            # Sólo el tipo: el mensaje de httpx puede traer la URL o cabeceras.
            logger.warning("D-Control gate: %s", type(exc).__name__)
            return _error(502, "D-Control no responde")
        if answer.is_redirect:
            return _error(502, "D-Control no responde")
        if answer.status_code == 401:
            return _error(503, "D-Control rechazó la credencial del host")

        passed = {name: answer.headers[name] for name in _RESPONSE_HEADERS if name in answer.headers}
        passed["content-security-policy"] = _reframe(answer.headers.get("content-security-policy"), ancestors)
        passed["x-content-type-options"] = "nosniff"
        return Response(answer.content, status_code=answer.status_code, headers=passed)

    app = Starlette(routes=[Route("/{path:path}", gate, methods=_ALL_METHODS)])
    app.state.client = client
    return app


def start_d_control_gate(get_config: Callable[[], DControlConfig] = load_d_control_config) -> None:
    """Levanta la puerta en un hilo; si el puerto está ocupado lo registra y Daimon sigue sin ella."""
    import uvicorn

    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    try:
        port = d_control_port()
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        sock.bind(("127.0.0.1", port))
    except (ValueError, OverflowError, OSError) as exc:
        sock.close()
        logger.warning("D-Control gate: no pudo abrir el puerto (%s); Daimon sigue sin ella", type(exc).__name__)
        return
    config = uvicorn.Config(build_d_control_gate(get_config, port=port), log_level="warning", access_log=False)
    server = uvicorn.Server(config)
    threading.Thread(target=lambda: server.run(sockets=[sock]), name="d-control-gate", daemon=True).start()
