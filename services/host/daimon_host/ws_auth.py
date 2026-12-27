"""API-key enforcement for WebSocket routes.

``RequireApiKeyMiddleware`` (Starlette ``BaseHTTPMiddleware``) **only runs on
HTTP scopes** — a WebSocket handshake never reaches it. Eso dejaba
``/ws/terminal`` (una PowerShell interactiva con `-ExecutionPolicy Bypass`,
cwd = la raíz del repo) COMPLETAMENTE sin autenticar: cualquiera que alcance el
puerto obtenía una shell. Y el puerto puede ser alcanzable por un túnel: no hay
que confiar en que no lo sea.

Un browser no puede mandar headers en `new WebSocket()`, así que el handshake
acepta la clave por tres canales, en orden:

1. ``X-Daimon-Key`` header — clientes nativos (Android, Tauri, curl).
2. ``Sec-WebSocket-Protocol: daimon-key.<clave>`` — el canal del browser que NO
   deja la clave escrita en logs de acceso ni en el historial de URLs.
3. ``?key=<clave>`` — último recurso (queda en los logs; documentado igual
   porque es el único que funciona en clientes WS muy viejos).
"""

from __future__ import annotations

from starlette.websockets import WebSocket

from .api_key import API_KEY_HEADER, API_KEY_QUERY_PARAM, auth_enabled, key_matches
from .auth_middleware import is_loopback
from .origins import local_browser_origin, local_host_header

# Prefijo del subprotocolo que transporta la clave (canal 2).
WS_KEY_SUBPROTOCOL_PREFIX = "daimon-key."

# Código de cierre WS para "policy violation" (RFC 6455). Es el equivalente
# WebSocket de un 401: el handshake se acepta y se cierra en el acto.
WS_CLOSE_POLICY_VIOLATION = 1008


def _supplied_key(websocket: WebSocket) -> str | None:
    """Extract the presented API key from a handshake, whatever channel it used."""
    header = websocket.headers.get(API_KEY_HEADER)
    if header:
        return header

    for protocol in _requested_subprotocols(websocket):
        if protocol.startswith(WS_KEY_SUBPROTOCOL_PREFIX):
            return protocol[len(WS_KEY_SUBPROTOCOL_PREFIX) :]

    return websocket.query_params.get(API_KEY_QUERY_PARAM)


def _requested_subprotocols(websocket: WebSocket) -> list[str]:
    """Subprotocols the client offered, in order."""
    raw = websocket.headers.get("sec-websocket-protocol", "")
    return [item.strip() for item in raw.split(",") if item.strip()]


async def authorize_websocket(websocket: WebSocket) -> bool:
    """Accept the socket only if it presents the shared secret.

    Closes the connection with 1008 (policy violation) when the key is missing or
    wrong. When ``DAIMON_API_KEY`` is unset, auth is disabled for this machine's own
    windows and tools; a foreign page is still refused, as in the HTTP middleware and host-rs.

    Args:
        websocket: The incoming WebSocket, not yet accepted.

    Returns:
        True when the socket was accepted and the handler may proceed; False when
        it was rejected and closed (the handler must return immediately).
    """
    if not auth_enabled():
        # Sin clave, igual no entra una página ajena: CORS no alcanza a los WebSocket.
        peer = websocket.client.host if websocket.client else None
        origin = websocket.headers.get("origin")
        home = local_host_header(websocket.headers.get("host")) and (origin is None or local_browser_origin(origin))
        if is_loopback(peer) and not home:
            await websocket.close(code=WS_CLOSE_POLICY_VIOLATION)
            return False
        await websocket.accept()
        return True

    supplied = _supplied_key(websocket)
    if not key_matches(supplied):
        # `close()` sin `accept()` previo responde 403 al handshake, que es lo que
        # queremos: el cliente nunca ve un socket abierto.
        await websocket.close(code=WS_CLOSE_POLICY_VIOLATION)
        return False

    # Si la clave vino por subprotocolo hay que devolverlo, o el browser aborta la
    # conexión por "subprotocol mismatch".
    offered = _requested_subprotocols(websocket)
    echo = next((p for p in offered if p.startswith(WS_KEY_SUBPROTOCOL_PREFIX)), None)
    await websocket.accept(subprotocol=echo)
    return True
