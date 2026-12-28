"""Qué herramientas tiene un conector de Claude Code, preguntándoselo a él.

Se pregunta al prenderlo (`claude_connectors.turn_on`), con el cliente MCP oficial, y sirve para darle a
Claude una por una en vez del servidor entero: un servidor de trabajo junta «buscar» con «borrar» y
«mandar un mensaje», y adentro de Daimon el programa no puede preguntar antes de cada llamada.
"""

from __future__ import annotations

import asyncio
import json
import os
import subprocess
from pathlib import Path
from typing import Any

#: Un programa puede bajarse la primera vez (`npx`), por eso no son cinco segundos.
LIST_TIMEOUT_SECS = 45.0
_HELPER_TIMEOUT_SECS = 10.0
_MAX_TOOLS = 400


def list_tools(definition: dict[str, Any], start: Path) -> list[dict[str, Any]]:
    """`[{name, reads}]` de un servidor con sus variables ya puestas. Bloquea: va en un hilo.

    Raises:
        Exception: lo que haya fallado (red, permiso, programa que no está). Quien llama lo cuenta sin
            repetir el texto, que puede traer la clave.
    """
    return asyncio.run(asyncio.wait_for(_ask(definition, start), LIST_TIMEOUT_SECS))


def _headers(definition: dict[str, Any], start: Path) -> dict[str, str]:
    headers = {str(key): str(value) for key, value in (definition.get("headers") or {}).items()}
    helper = definition.get("headersHelper")
    if isinstance(helper, str) and helper:
        done = subprocess.run(  # noqa: S602 — lo escribió la persona en su configuración y Claude Code hace lo mismo
            helper, shell=True, cwd=start, capture_output=True, timeout=_HELPER_TIMEOUT_SECS, check=True
        )
        headers |= {str(key): str(value) for key, value in json.loads(done.stdout).items()}
    return headers


async def _ask(definition: dict[str, Any], start: Path) -> list[dict[str, Any]]:
    import httpx2
    from mcp import ClientSession, types
    from mcp.client.sse import sse_client
    from mcp.client.stdio import StdioServerParameters, stdio_client
    from mcp.client.streamable_http import streamable_http_client

    from ..mcp_conexiones import es_solo_lectura

    async def read(streams: Any) -> list[dict[str, Any]]:
        found: list[dict[str, Any]] = []
        async with ClientSession(streams[0], streams[1]) as session:
            await session.initialize()
            cursor: str | None = None
            while len(found) < _MAX_TOOLS:
                page = await session.list_tools(params=types.PaginatedRequestParams(cursor=cursor))
                for tool in page.tools:
                    notes = tool.annotations.model_dump(mode="json", exclude_none=True) if tool.annotations else {}
                    found.append({"name": tool.name, "reads": es_solo_lectura(notes)})
                cursor = page.next_cursor
                if not cursor:
                    break
        return found[:_MAX_TOOLS]

    if definition.get("command"):
        args = definition.get("args")
        own = {str(key): str(value) for key, value in (definition.get("env") or {}).items()}
        server = StdioServerParameters(
            command=str(definition["command"]),
            args=[str(arg) for arg in args] if isinstance(args, list) else [],
            env={**os.environ, **own},
            cwd=start,
        )
        with open(os.devnull, "w", encoding="utf-8") as quiet:
            async with stdio_client(server, errlog=quiet) as streams:
                return await read(streams)

    url, headers = str(definition["url"]), _headers(definition, start)
    if definition.get("type") == "sse":

        def no_redirects(headers: Any = None, timeout: Any = None, auth: Any = None) -> httpx2.AsyncClient:
            return httpx2.AsyncClient(headers=headers, timeout=timeout, auth=auth)

        async with sse_client(url, headers=headers, httpx_client_factory=no_redirects) as streams:
            return await read(streams)
    # Sin seguir redirecciones: las claves van sólo a la dirección que la persona ve.
    async with (
        httpx2.AsyncClient(headers=headers, timeout=LIST_TIMEOUT_SECS) as http,
        streamable_http_client(url, http_client=http) as streams,
    ):
        return await read(streams)
