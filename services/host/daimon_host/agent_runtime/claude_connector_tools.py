"""Qué herramientas tiene un conector de Claude Code, preguntándoselo a él.

Se pregunta al prenderlo (`claude_connectors.turn_on`), con el cliente MCP oficial, y sirve para darle a
Claude una por una en vez del servidor entero: un servidor de trabajo junta «buscar» con «borrar» y
«mandar un mensaje», y adentro de Daimon el programa no puede preguntar antes de cada llamada.
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import subprocess
from pathlib import Path
from typing import Any

from ..child_env import sanitized_child_environment

# El cliente MCP anota entero cada renglón que no entiende, y un programa puede imprimir ahí su clave.
for _library in ("mcp", "client"):
    logging.getLogger(_library).setLevel(logging.CRITICAL)

LIST_TIMEOUT_SECS = 45.0
#: Un programa puede bajarse entero la primera vez (`npx shadcn`), y con los datos del teléfono 45 s no alcanzan.
PROGRAM_TIMEOUT_SECS = 180.0
_HELPER_TIMEOUT_SECS = 10.0
_MAX_TOOLS = 400


class Refused(Exception):
    """El servidor contestó con un código de error. El cliente MCP se lo guarda y sólo dice que se cortó."""

    def __init__(self, status: int) -> None:
        super().__init__(status)
        self.status = status


def list_tools(definition: dict[str, Any], start: Path) -> list[dict[str, Any]]:
    """`[{name, reads}]` de un servidor con sus variables ya puestas. Bloquea: va en un hilo.

    Raises:
        Exception: lo que haya fallado (red, permiso, programa que no está). Quien llama lo cuenta sin
            repetir el texto, que puede traer la clave.
    """
    limit = PROGRAM_TIMEOUT_SECS if definition.get("command") else LIST_TIMEOUT_SECS
    return asyncio.run(asyncio.wait_for(_ask(definition, start), limit))


def _causes(exc: BaseException) -> list[BaseException]:
    """El error y los que trae adentro: el cliente MCP los devuelve en grupo."""
    inner = list(exc.exceptions) if isinstance(exc, BaseExceptionGroup) else [exc.__cause__ or exc.__context__]
    return [exc, *(found for item in inner if item is not None for found in _causes(item))]


def reason(exc: BaseException, definition: dict[str, Any]) -> str:
    """Por qué no anduvo, para la persona. Sale del tipo de error y nunca de su texto, que puede traer la clave."""
    import httpx2
    from mcp import MCPError
    from mcp.types import CONNECTION_CLOSED

    causes = _causes(exc)
    program = Path(str(definition.get("command") or "")).name
    status = next((cause.status for cause in causes if isinstance(cause, Refused)), None)
    if status in (401, 403):
        return "rechazó la clave o pide iniciar sesión."
    if status:
        return f"contestó con un error ({status})."
    if program and any(isinstance(cause, (FileNotFoundError, PermissionError)) for cause in causes):
        return f"necesita «{program}» y no está en esta computadora."
    if any(isinstance(cause, (TimeoutError, httpx2.TimeoutException)) for cause in causes):
        if program:
            return "tardó demasiado. La primera vez se baja de internet: probá de nuevo con mejor conexión."
        return "tardó demasiado en contestar."
    if any(isinstance(cause, httpx2.TransportError) for cause in causes):
        return "no contestó: no se pudo llegar a su servidor."
    if program and any(isinstance(cause, MCPError) and cause.code == CONNECTION_CLOSED for cause in causes):
        return "se cerró al arrancar: probalo en Claude Code."
    return "no anduvo: probalo en Claude Code."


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
    statuses: list[int] = []
    try:
        return await _read_tools(definition, start, statuses)
    except Exception:
        if statuses and statuses[-1] >= 400:
            raise Refused(statuses[-1]) from None
        raise


async def _page(session: Any, channel: Any, cursor: str | None) -> tuple[list[dict[str, Any]], str | None]:
    """Una página de herramientas y dónde sigue.

    Con una mal armada la librería rechaza la lista entera. Claude Code saltea ésa y usa las demás
    (2.1.354, medido el 28/12): ahí se lee tal como vino.
    """
    from mcp import types
    from pydantic import ValidationError

    try:
        page = await session.list_tools(params=types.PaginatedRequestParams(cursor=cursor))
        return [tool.model_dump(mode="json", exclude_none=True) for tool in page.tools], page.next_cursor
    except ValidationError:
        raw = await channel.send_raw_request("tools/list", {"cursor": cursor} if cursor else {}, {})
        return [item for item in raw["tools"] if _usable(item)], raw.get("nextCursor")


def _usable(item: Any) -> bool:
    if not isinstance(item, dict) or not isinstance(item.get("name"), str):
        return False
    takes = item.get("inputSchema")
    return isinstance(takes, dict) and takes.get("type") == "object" and isinstance(item.get("annotations", {}), dict)


async def _read_tools(definition: dict[str, Any], start: Path, statuses: list[int]) -> list[dict[str, Any]]:
    import httpx2
    from mcp import ClientSession
    from mcp.client.sse import sse_client
    from mcp.client.stdio import StdioServerParameters, stdio_client
    from mcp.client.streamable_http import streamable_http_client
    from mcp.shared.jsonrpc_dispatcher import JSONRPCDispatcher

    from ..mcp_conexiones import es_solo_lectura

    async def read(streams: Any) -> list[dict[str, Any]]:
        found: list[dict[str, Any]] = []
        channel = JSONRPCDispatcher(streams[0], streams[1])
        async with ClientSession(dispatcher=channel) as session:
            await session.initialize()
            cursor: str | None = None
            while len(found) < _MAX_TOOLS:
                tools, cursor = await _page(session, channel, cursor)
                found += [{"name": tool["name"], "reads": es_solo_lectura(tool.get("annotations"))} for tool in tools]
                if not cursor:
                    break
        return found[:_MAX_TOOLS]

    if definition.get("command"):
        args = definition.get("args")
        own = {str(key): str(value) for key, value in (definition.get("env") or {}).items()}
        server = StdioServerParameters(
            command=str(definition["command"]),
            args=[str(arg) for arg in args] if isinstance(args, list) else [],
            # El mismo entorno que le toca después, cuando lo arranca Claude: sin las claves de Daimon.
            env={**sanitized_child_environment(), **own},
            cwd=start,
        )
        with open(os.devnull, "w", encoding="utf-8") as quiet:
            async with stdio_client(server, errlog=quiet) as streams:
                return await read(streams)

    url, headers = str(definition["url"]), _headers(definition, start)
    sse = definition.get("type") == "sse"

    async def note(response: httpx2.Response) -> None:
        # Fuera de SSE el GET es opcional: muchos servidores lo rechazan y andan.
        if sse or response.request.method == "POST":
            statuses.append(response.status_code)

    hooks = {"response": [note]}
    if sse:

        def no_redirects(headers: Any = None, timeout: Any = None, auth: Any = None) -> httpx2.AsyncClient:
            return httpx2.AsyncClient(headers=headers, timeout=timeout, auth=auth, event_hooks=hooks)

        async with sse_client(url, headers=headers, httpx_client_factory=no_redirects) as streams:
            return await read(streams)
    # Sin seguir redirecciones: las claves van sólo a la dirección que la persona ve.
    async with (
        httpx2.AsyncClient(headers=headers, timeout=LIST_TIMEOUT_SECS, event_hooks=hooks) as http,
        streamable_http_client(url, http_client=http) as streams,
    ):
        return await read(streams)
