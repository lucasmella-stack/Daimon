"""Tool loop streaming-ready para el chat."""

from __future__ import annotations

import json
from collections.abc import Callable
from typing import Any

from .hooks import HookBus
from .llm_client import LlmClient
from .session import ChatSession
from .tool_registry import ToolRegistry

MAX_TOOL_ITERATIONS = 5
MAX_TOOL_RESULT_CHARS = 8_000

DeltaSink = Callable[[str], None]
ToolCallSink = Callable[[str, dict[str, Any]], None]


async def run_tool_loop(
    llm: LlmClient,
    registry: ToolRegistry,
    tools_openai: list[dict[str, Any]],
    session: ChatSession,
    hook_bus: HookBus | None = None,
    on_delta: DeltaSink | None = None,
    on_tool_call: ToolCallSink | None = None,
) -> str:
    for _ in range(MAX_TOOL_ITERATIONS):
        result = await llm.stream_chat_with_tools(
            session.history,
            tools=tools_openai,
            on_delta=on_delta,
        )
        if not result.tool_calls:
            session.add_assistant(result.content)
            return result.content

        session.add_assistant(result.content, tool_calls=result.tool_calls)
        for tool_call in result.tool_calls:
            name, args = _extract_tool_call(tool_call)
            if on_tool_call is not None:
                on_tool_call(name, args)
            tool_result = await _call_tool(registry, name, args)
            if hook_bus is not None:
                await hook_bus.emit(
                    "tool_called",
                    name=name,
                    args=args,
                    result_preview=tool_result[:500],
                )
            session.add_tool_result(
                name=name,
                tool_call_id=str(tool_call.get("id", "")),
                content=tool_result[:MAX_TOOL_RESULT_CHARS],
            )

    final = "(loop de tools cortado por límite de iteraciones)"
    session.add_assistant(final)
    if on_delta is not None:
        on_delta(final)
    return final


async def _call_tool(registry: ToolRegistry, name: str, args: dict[str, Any]) -> str:
    try:
        return await registry.call(name, args)
    except Exception as e:
        return f"error: {type(e).__name__}: {e}"


def _extract_tool_call(tool_call: dict[str, Any]) -> tuple[str, dict[str, Any]]:
    fn = tool_call.get("function", {})
    name = str(fn.get("name", "")) if isinstance(fn, dict) else ""
    raw_args = fn.get("arguments", "{}") if isinstance(fn, dict) else "{}"
    try:
        if isinstance(raw_args, str):
            args = json.loads(raw_args)
        elif isinstance(raw_args, dict):
            args = dict(raw_args)
        else:
            args = {}
    except (ValueError, TypeError):
        args = {}
    return name, args if isinstance(args, dict) else {}
