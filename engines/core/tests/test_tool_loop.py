"""Tests para run_tool_loop."""

from __future__ import annotations

import json
from dataclasses import dataclass
from typing import Any

import pytest

from daimon_core.hooks import HookBus, HookEvent, HookPayload
from daimon_core.llm_client import ToolCallResult
from daimon_core.session import ChatSession
from daimon_core.tool_loop import run_tool_loop


class FakeLlm:
    def __init__(self, results: list[ToolCallResult]) -> None:
        self.results = results

    async def stream_chat_with_tools(
        self,
        messages: list[object],
        tools: list[dict[str, Any]],
        on_delta,
    ) -> ToolCallResult:
        result = self.results.pop(0)
        if result.content and on_delta is not None:
            on_delta(result.content)
        return result


@dataclass
class FakeRegistry:
    calls: list[tuple[str, dict[str, Any]]]

    async def call(self, name: str, args: dict[str, Any]) -> str:
        self.calls.append((name, args))
        return "tool-result"


def _tool_call(name: str, args: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": "call_1",
        "type": "function",
        "function": {"name": name, "arguments": json.dumps(args)},
    }


@pytest.mark.asyncio
async def test_run_tool_loop_executes_tool_then_streams_final() -> None:
    llm = FakeLlm(
        [
            ToolCallResult(
                content="",
                tool_calls=[_tool_call("recall", {"q": "x"})],
                finish_reason="tool_calls",
            ),
            ToolCallResult(content="listo", tool_calls=[], finish_reason="stop"),
        ]
    )
    registry = FakeRegistry(calls=[])
    session = ChatSession(system_prompt="sys")
    hooks = HookBus()
    events: list[tuple[HookEvent, HookPayload]] = []
    hooks.on("tool_called", lambda event, payload: events.append((event, payload)))
    deltas: list[str] = []
    tool_names: list[str] = []

    reply = await run_tool_loop(
        llm,  # type: ignore[arg-type]
        registry,  # type: ignore[arg-type]
        tools_openai=[],
        session=session,
        hook_bus=hooks,
        on_delta=deltas.append,
        on_tool_call=lambda name, args: tool_names.append(name),
    )

    assert reply == "listo"
    assert deltas == ["listo"]
    assert tool_names == ["recall"]
    assert registry.calls == [("recall", {"q": "x"})]
    assert [message.role for message in session.history] == [
        "system",
        "assistant",
        "tool",
        "assistant",
    ]
    assert events[0][0] == "tool_called"
    assert events[0][1]["name"] == "recall"


@pytest.mark.asyncio
async def test_run_tool_loop_stops_after_iteration_limit() -> None:
    llm = FakeLlm(
        [
            ToolCallResult(
                content="", tool_calls=[_tool_call("x", {})], finish_reason="tool_calls"
            )
        ]
        * 6
    )
    session = ChatSession(system_prompt="sys")

    reply = await run_tool_loop(
        llm,  # type: ignore[arg-type]
        FakeRegistry(calls=[]),  # type: ignore[arg-type]
        tools_openai=[],
        session=session,
    )

    assert "límite de iteraciones" in reply
