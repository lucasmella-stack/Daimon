"""Shared-secret API key checked on every HTTP request except a tiny exempt list.

Mirrors ``services/host-rs/src/auth.rs`` so both backends enforce the identical
contract for the Android app (and anything else reaching this host beyond
localhost). The key itself lives in :mod:`daimon_host.api_key` — this module is
only the HTTP enforcement point.

``DAIMON_API_KEY`` unset -> auth disabled (today's trust-the-LAN default for
local dev). Generate one with ``scripts/generate-daimon-api-key.ps1`` before
exposing this host to a LAN or a Tailscale tailnet.

OJO — este middleware es ``BaseHTTPMiddleware``: **Starlette solo lo corre en
scopes HTTP**. Los WebSockets (``/ws/terminal``) NO pasan por
acá y deben autenticarse ellos mismos con :mod:`daimon_host.ws_auth`.
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable

from starlette.middleware.base import BaseHTTPMiddleware
from starlette.requests import Request
from starlette.responses import JSONResponse, Response

from .api_key import API_KEY_HEADER, auth_enabled, key_matches, local_bootstrap_allowed
from .origins import local_browser_origin, local_host_header

__all__ = ["API_KEY_HEADER", "RequireApiKeyMiddleware"]

# Paths reachable without the shared key. Cada entrada necesita una razón por la
# que NO puede mandar el header — si un endpoint nuevo "no anda con auth", el bug
# está en el cliente, no acá.
#
#   /api/auth/          bootstrap de cuentas: el cliente todavía no tiene sesión.
#                       Idéntico al exento de host-rs (auth.rs).
#   /health             sonda de vida; no expone nada sensible.
_EXEMPT_PREFIXES = ("/api/auth/",)
_EXEMPT_PATHS = ("/health",)

#: Adónde vuelve el navegador después de un inicio de sesión en otro sitio. La misma lista que host-rs.
LOGIN_RETURNS = frozenset(
    {
        "/v1/mail/oauth/callback",
        "/v1/mail/outlook/callback",
        "/v1/mcp/oauth/callback",
        "/v1/provider-connections/openrouter/callback",
    }
)

_LOOPBACK_HOSTS = ("127.0.0.1", "::1", "localhost")


def is_loopback(peer: str | None) -> bool:
    """El socket viene de esta máquina, también si IPv6 lo nombra `::ffff:127.0.0.1`."""
    return (peer or "").removeprefix("::ffff:") in _LOOPBACK_HOSTS


def _loopback_exempt(request: Request) -> bool:
    """Loopback exemption — espeja ``host-rs/src/auth.rs`` (ver su doc de módulo).

    La key protege al host de la red (tailnet/LAN); a los clientes de la propia
    máquina los distingue el peer TCP (``request.client`` — el socket, jamás un
    header forwardeable) más el ``Origin``: un navegador local hostil puede
    disparar fetch contra 127.0.0.1 pero no puede falsificar su ``Origin``, y
    los clientes sin ``Origin`` (curl, scripts, la app nativa) son procesos del
    mismo usuario, que ya pueden leer ``.env``.
    """
    if request.client is None or not is_loopback(request.client.host):
        return False
    return _local_browser_or_tool(request)


def _local_browser_or_tool(request: Request) -> bool:
    """El pedido nombra a esta máquina y viene de una ventana de casa o de ningún navegador.

    Dos cosas que un peer loopback no garantiza: que el ``Host`` sea local (un
    dominio ajeno apuntado a 127.0.0.1 llega same-origin, sin ``Origin``) y que
    el ``Origin`` sea de casa (``*.ts.net`` lo publica cualquiera).
    """
    if not local_host_header(request.headers.get("host")):
        return False
    if _opens_a_secret(request):
        return False
    origin = request.headers.get("origin")
    return origin is None or local_browser_origin(origin)


def _opens_a_secret(request: Request) -> bool:
    """Un navegador que ABRE una dirección (no un ``fetch``) no manda ``Origin``.

    Así el navegador del agente, llevado por una página hostil, podía leer la key o un archivo de la
    persona. La app pide todo con ``fetch``; como página se abren sólo la sonda, el login y la vuelta de
    un inicio de sesión. Se dice lo que se puede, no lo que no: así una ruta nueva nace cerrada.
    """
    path = request.url.path
    page = path in _EXEMPT_PATHS or path.startswith(_EXEMPT_PREFIXES) or path in LOGIN_RETURNS
    return request.headers.get("sec-fetch-mode") == "navigate" and not page


class RequireApiKeyMiddleware(BaseHTTPMiddleware):
    """Rejects HTTP requests missing/mismatching ``X-Daimon-Key``."""

    async def dispatch(self, request: Request, call_next: Callable[[Request], Awaitable[Response]]) -> Response:
        path = request.url.path
        # Entrega la key: mismo filtro que la exención, además del peer loopback.
        local_bootstrap = (
            path == "/v1/local/bootstrap"
            and local_bootstrap_allowed(request.client.host if request.client else None)
            and _local_browser_or_tool(request)
        )
        if not auth_enabled():
            # Sin clave la puerta queda abierta, pero no para una página ajena abierta en esta máquina.
            peer = request.client.host if request.client else None
            if is_loopback(peer) and path not in _EXEMPT_PATHS and not _local_browser_or_tool(request):
                return JSONResponse({"detail": "origin not allowed"}, status_code=401)
            return await call_next(request)
        if path in _EXEMPT_PATHS or path.startswith(_EXEMPT_PREFIXES) or local_bootstrap:
            return await call_next(request)

        if not key_matches(request.headers.get(API_KEY_HEADER)):
            if _loopback_exempt(request):
                return await call_next(request)
            return JSONResponse({"detail": "invalid or missing API key"}, status_code=401)
        return await call_next(request)
