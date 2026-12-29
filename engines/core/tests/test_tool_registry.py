"""Tests para ToolRegistry compuesto."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

import pytest

from daimon_core.mcp_tools import McpTool
from daimon_core.tool_registry import ToolRegistry


@dataclass
class StaticProvider:
    label: str
    tools: list[McpTool]
    prefix: str

    async def discover(self) -> list[McpTool]:
        return self.tools

    def has(self, name: str) -> bool:
        return any(tool.name == name for tool in self.tools)

    async def call(self, name: str, args: dict[str, Any]) -> str:
        return f"{self.prefix}:{name}:{sorted(args)}"


def _tool(name: str) -> McpTool:
    return McpTool(name=name, description=name, input_schema={"type": "object"})


@pytest.mark.asyncio
async def test_tool_registry_discovers_counts_and_routes_first_owner() -> None:
    first = StaticProvider("locales", [_tool("shared"), _tool("local_only")], "L")
    second = StaticProvider("MCP", [_tool("shared"), _tool("remote_only")], "M")
    registry = ToolRegistry((first, second))

    tools = await registry.discover()

    assert [tool.name for tool in tools] == ["shared", "local_only", "remote_only"]
    assert registry.counts() == {"locales": 2, "MCP": 2}
    assert registry.has("remote_only")
    assert await registry.call("shared", {"x": 1}) == "L:shared:['x']"
    assert await registry.call("remote_only", {}) == "M:remote_only:[]"


@pytest.mark.asyncio
async def test_tool_registry_unknown_tool_returns_error() -> None:
    registry = ToolRegistry((StaticProvider("empty", [], "E"),))
    await registry.discover()

    assert await registry.call("nope", {}) == "error: tool desconocida: nope"
