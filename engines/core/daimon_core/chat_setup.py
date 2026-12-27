"""Composition root del chat: resuelve endpoints y cablea tools/historial.

Separado de `chat` para que el REPL quede con una sola responsabilidad (leer,
pedir, imprimir) y el armado de dependencias sea testeable sin abrir una consola.
"""

from __future__ import annotations

import logging
from typing import Any

from rich.console import Console

from .config import LlmEndpoint, llm_endpoint, local_llm_endpoint, memory_endpoint
from .history_store import ChatHistoryStore
from .hooks import HookBus
from .mcp_tools import McpToolHub, to_openai_tools
from .tool_registry import LocalToolsProvider, McpToolsProvider, ToolRegistry
from .tools_local import LocalToolRegistry

console = Console()
log = logging.getLogger("daimon.chat")


def resolve_endpoint(local: bool) -> LlmEndpoint:
    """Elige el endpoint LLM del chat según el flag `--local`."""
    return local_llm_endpoint() if local else llm_endpoint()


async def setup_tools(
    use_tools: bool,
) -> tuple[ToolRegistry | None, list[dict[str, Any]], LocalToolsProvider | None]:
    """Descubre las tools (locales + MCP) y las adapta al formato OpenAI."""
    if not use_tools:
        return None, [], None
    local_provider = LocalToolsProvider(LocalToolRegistry.from_env())
    endpoint = memory_endpoint()
    mcp_provider = McpToolsProvider(
        McpToolHub(endpoint.url, headers=endpoint.auth_headers())
    )
    registry = ToolRegistry((local_provider, mcp_provider))
    discovered = await registry.discover()
    return registry, to_openai_tools(discovered), local_provider


def setup_history(use_history: bool) -> tuple[ChatHistoryStore | None, str | None]:
    """Abre el historial local. Degrada a None si el store no está disponible."""
    if not use_history:
        return None, None
    try:
        store = ChatHistoryStore.default()
        return store, store.start_session()
    except Exception as e:
        console.print(f"[yellow]Historial NO disponible: {type(e).__name__}: {e}[/]")
        return None, None


def attach_history_hooks(
    hooks: HookBus,
    store: ChatHistoryStore,
    session_id: str,
) -> None:
    """Engancha el guardado de turnos y el cierre de sesión al hook bus.

    Los fallos se loguean y se tragan: perder un turno de historial nunca puede
    tumbar la conversación en curso.
    """

    def on_turn_end(_event: str, payload: dict[str, object]) -> None:
        user_input = str(payload.get("user_input") or "")
        reply = str(payload.get("reply") or "")
        if not user_input or not reply:
            return
        try:
            store.record_turn(session_id, user_input, reply)
        except Exception as e:
            log.warning("no se pudo guardar turno en historial: %s", e)

    def on_session_end(_event: str, _payload: dict[str, object]) -> None:
        try:
            store.finish_session(session_id)
        except Exception as e:
            log.warning("no se pudo cerrar sesion de historial: %s", e)

    hooks.on("turn_end", on_turn_end)
    hooks.on("session_end", on_session_end)
