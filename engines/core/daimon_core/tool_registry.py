"""Registry compuesto de tool providers."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Protocol

from .mcp_tools import McpTool, McpToolHub
from .tools_local import LocalToolRegistry


class ToolProvider(Protocol):
    label: str

    async def discover(self) -> list[McpTool]: ...

    def has(self, name: str) -> bool: ...

    async def call(self, name: str, args: dict[str, Any]) -> str: ...


@dataclass
class LocalToolsProvider:
    registry: LocalToolRegistry
    label: str = "locales"

    @property
    def cwd(self) -> str:
        return str(self.registry.cwd)

    async def discover(self) -> list[McpTool]:
        return self.registry.discover()

    def has(self, name: str) -> bool:
        return self.registry.has(name)

    async def call(self, name: str, args: dict[str, Any]) -> str:
        return await self.registry.call(name, args)


@dataclass
class McpToolsProvider:
    hub: McpToolHub
    label: str = "MCP"
    _names: set[str] = field(default_factory=set, init=False, repr=False)

    async def discover(self) -> list[McpTool]:
        tools = await self.hub.discover()
        self._names = {tool.name for tool in tools}
        return tools

    def has(self, name: str) -> bool:
        return name in self._names

    async def call(self, name: str, args: dict[str, Any]) -> str:
        return await self.hub.call(name, args)


@dataclass
class ToolRegistry:
    providers: tuple[ToolProvider, ...]
    _owners: dict[str, ToolProvider] = field(
        default_factory=dict, init=False, repr=False
    )
    _counts: dict[str, int] = field(default_factory=dict, init=False, repr=False)

    async def discover(self) -> list[McpTool]:
        self._owners.clear()
        self._counts.clear()
        discovered: list[McpTool] = []
        for provider in self.providers:
            tools = await provider.discover()
            self._counts[provider.label] = len(tools)
            for tool in tools:
                if tool.name in self._owners:
                    continue
                self._owners[tool.name] = provider
                discovered.append(tool)
        return discovered

    def counts(self) -> dict[str, int]:
        return dict(self._counts)

    def has(self, name: str) -> bool:
        return name in self._owners or any(
            provider.has(name) for provider in self.providers
        )

    async def call(self, name: str, args: dict[str, Any]) -> str:
        provider = self._owners.get(name)
        if provider is None:
            provider = next(
                (candidate for candidate in self.providers if candidate.has(name)),
                None,
            )
        if provider is None:
            return f"error: tool desconocida: {name}"
        return await provider.call(name, args)
