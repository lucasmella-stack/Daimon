"""Cliente MCP por HTTP, sin dependencias: JSON-RPC sobre urllib y respuestas SSE.

El host declara cero dependencias, así que no usa el SDK de MCP: habla el protocolo a mano, como
ya lo hacía con misMEM (`mismem_client.py`, que ahora usa este cliente). Sirve para cualquier
servidor por "streamable HTTP": uno sin estado como misMEM contesta `tools/call` directo; uno
con sesión pide `initialize` primero y devuelve un `Mcp-Session-Id` que va en cada pedido.
"""

from __future__ import annotations

import json
import urllib.request
from typing import Any

PROTOCOL_VERSION = "2025-06-18"

BASE_HEADERS = {
    "Content-Type": "application/json",
    "Accept": "application/json, text/event-stream",
    "MCP-Protocol-Version": PROTOCOL_VERSION,
    "User-Agent": "daimon-host",
}


class McpError(RuntimeError):
    """El servidor contestó un error de JSON-RPC (no un fallo de red)."""

    def __init__(self, message: str, *, code: int | None = None) -> None:
        super().__init__(message)
        self.code = code


def parse_mcp_response(raw: str) -> dict:
    """El servidor contesta en frames SSE (event:/data:) o en JSON plano: se aceptan los dos.

    En SSE un evento puede partir su `data` en varias líneas y el stream puede traer otros
    eventos antes de la respuesta (una notificación, un keep-alive vacío): vale el primero que
    trae `id`, y si ninguno lo trae, el último.
    """
    if not any(line.startswith("data:") for line in raw.splitlines()):
        return json.loads(raw)
    events: list[dict] = []
    for block in raw.replace("\r\n", "\n").split("\n\n"):
        data = "\n".join(line[5:].lstrip() for line in block.splitlines() if line.startswith("data:"))
        if data.strip():
            events.append(json.loads(data))
    if not events:
        raise ValueError("respuesta SSE sin datos")
    return next((event for event in events if "id" in event), events[-1])


class McpHttpClient:
    """Un servidor MCP por HTTP.

    Args:
        url: El endpoint MCP (p. ej. `https://memoria.example.com/mcp`).
        headers: Headers extra; la autorización va acá y nunca se loguea.
        timeout: Segundos por pedido.
    """

    def __init__(self, url: str, *, headers: dict[str, str] | None = None, timeout: float = 5.0) -> None:
        self.url = url
        self._headers = dict(headers or {})
        self.timeout = timeout
        self._session: str | None = None
        self._next_id = 0

    def _post(self, payload: dict[str, Any]) -> tuple[str, str | None]:
        headers = {**BASE_HEADERS, **self._headers}
        if self._session:
            headers["Mcp-Session-Id"] = self._session
        # La autorización no sigue a un redirect: urllib reenvía los headers comunes a otro host.
        auth = next((headers.pop(k) for k in list(headers) if k.lower() == "authorization"), None)
        request = urllib.request.Request(self.url, data=json.dumps(payload).encode("utf-8"), headers=headers)
        if auth:
            request.add_unredirected_header("Authorization", auth)
        with urllib.request.urlopen(request, timeout=self.timeout) as response:
            session = response.headers.get("Mcp-Session-Id") if response.headers else None
            return response.read().decode("utf-8", "replace"), session

    def rpc(self, method: str, params: dict[str, Any]) -> dict:
        """Un pedido JSON-RPC; devuelve la respuesta entera (con `result` o `error`).

        Raises:
            urllib.error.URLError / OSError: no se llegó al servidor.
            ValueError: la respuesta no es JSON.
        """
        self._next_id += 1
        raw, session = self._post({"jsonrpc": "2.0", "id": self._next_id, "method": method, "params": params})
        if session:
            self._session = session
        return parse_mcp_response(raw)

    def initialize(self, client_name: str = "daimon-host") -> dict:
        """El saludo de una sesión MCP; guarda el `Mcp-Session-Id` si el servidor lo da."""
        response = self.rpc(
            "initialize",
            {
                "protocolVersion": PROTOCOL_VERSION,
                "capabilities": {},
                "clientInfo": {"name": client_name, "version": "1"},
            },
        )
        result = _result(response)
        # La notificación no lleva id ni espera respuesta útil; un servidor sin estado la ignora.
        self._post({"jsonrpc": "2.0", "method": "notifications/initialized"})
        return result

    def list_tools(self) -> list[dict]:
        return list(_result(self.rpc("tools/list", {})).get("tools") or [])

    def call_tool(self, name: str, arguments: dict[str, Any]) -> dict:
        """El `result` de `tools/call`.

        Raises:
            McpError: el servidor contestó con `error`, o sin `result`.
        """
        return _result(self.rpc("tools/call", {"name": name, "arguments": arguments}))


def _result(response: dict) -> dict:
    if "error" in response:
        error = response.get("error")
        if not isinstance(error, dict):
            raise McpError(str(error))
        raise McpError(str(error.get("message") or error), code=error.get("code"))
    if not isinstance(response.get("result"), dict):
        raise McpError(f"respuesta sin result: {str(response)[:200]}")
    return response["result"]


__all__ = ["BASE_HEADERS", "McpError", "McpHttpClient", "parse_mcp_response"]
