"""MCP tool hub: descubre tools de un server MCP (HTTP streamable) y los expone
en formato OpenAI para tool-calling."""

from __future__ import annotations

import json
import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import dataclass
from typing import Any

log = logging.getLogger("daimon.mcp")


@dataclass(frozen=True)
class McpTool:
    name: str
    description: str
    input_schema: dict[str, Any]


class McpToolHub:
    """Wrapper stateless sobre `streamable_http_client` (SDK mcp 2).

    Cada llamada abre y cierra su propia sesión: simple, robusto frente a restarts.
    No mantiene conexión persistente; el costo extra es asumible para flujos REPL.
    """

    def __init__(
        self,
        url: str,
        timeout: float = 15.0,
        headers: dict[str, str] | None = None,
    ) -> None:
        self.url = url.rstrip("/") + (
            "/mcp" if not url.rstrip("/").endswith("/mcp") else ""
        )
        self.timeout = timeout
        # misMEM remoto (via Tailscale/reverse-proxy) exige Authorization: sin esto
        # todo tool-call MCP vuelve 401 y el chat se queda mudo sin memoria.
        self.headers = dict(headers or {})

    @asynccontextmanager
    async def _session(self) -> AsyncIterator[Any]:
        """Una sesión MCP ya inicializada.

        En mcp 2 los headers (el Authorization de misMEM) y el tiempo de espera
        viajan en el cliente HTTP, no en el transporte.
        """
        import httpx2
        from mcp import ClientSession
        from mcp.client.streamable_http import streamable_http_client
        from mcp.shared._httpx_utils import create_mcp_http_client

        # Lectura larga como antes (sse_read_timeout de 300 s): el server puede
        # tener el stream abierto.
        espera = httpx2.Timeout(self.timeout, read=300.0)
        async with (
            create_mcp_http_client(headers=self.headers, timeout=espera) as http,
            streamable_http_client(self.url, http_client=http) as flujos,
            ClientSession(flujos[0], flujos[1]) as session,
        ):
            await session.initialize()
            yield session

    async def discover(self) -> list[McpTool]:
        """Lista las tools del server. Devuelve lista vacía si el server no responde."""
        try:
            async with self._session() as session:
                listed = await session.list_tools()
        except Exception as e:
            log.warning("no se pudieron listar tools de %s: %s", self.url, e)
            return []

        out: list[McpTool] = []
        for t in getattr(listed, "tools", []):
            schema = getattr(t, "inputSchema", None) or {
                "type": "object",
                "properties": {},
            }
            out.append(
                McpTool(
                    name=str(getattr(t, "name", "")),
                    description=str(getattr(t, "description", "") or ""),
                    input_schema=schema
                    if isinstance(schema, dict)
                    else {"type": "object"},
                )
            )
        return [t for t in out if t.name]

    async def call(self, name: str, args: dict[str, Any]) -> str:
        """Llama una tool y devuelve el texto del primer content.

        Devuelve '' si no hay payload.
        """
        async with self._session() as session:
            result = await session.call_tool(name, args)

        text = _extract_text(result)
        if text is not None:
            return text
        # Fallback: serializar el resultado completo si no es text content.
        try:
            return json.dumps(result, default=str)[:4000]
        except (TypeError, ValueError):
            return str(result)[:4000]


def to_openai_tools(tools: list[McpTool]) -> list[dict[str, Any]]:
    """Adapter MCP → OpenAI Chat Completions `tools` field."""
    return [
        {
            "type": "function",
            "function": {
                "name": t.name,
                "description": t.description or t.name,
                "parameters": t.input_schema or {"type": "object", "properties": {}},
            },
        }
        for t in tools
    ]


def _extract_text(result: Any) -> str | None:
    content = getattr(result, "content", None)
    if not content:
        return None
    first = content[0]
    text = getattr(first, "text", None)
    if isinstance(text, str):
        return text
    if isinstance(first, dict):
        t = first.get("text")
        if isinstance(t, str):
            return t
    return None
