"""Tests para mcp_tools.discover/call/adapter."""

from __future__ import annotations

from contextlib import asynccontextmanager
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import pytest

from daimon_core.mcp_tools import McpTool, McpToolHub, to_openai_tools

_HTTP_CLIENTS: list = []


@asynccontextmanager
async def _fake_http_ctx(*args, **kwargs):
    _HTTP_CLIENTS.append(kwargs.get("http_client"))
    yield (None, None)


def _make_session(list_tools_result, call_tool_result=None):
    session = SimpleNamespace()
    session.initialize = AsyncMock(return_value=None)
    session.list_tools = AsyncMock(return_value=list_tools_result)
    session.call_tool = AsyncMock(return_value=call_tool_result)

    @asynccontextmanager
    async def _ctx(*args, **kwargs):
        yield session

    return _ctx, session


@pytest.mark.asyncio
async def test_discover_returns_tools():
    tool_a = SimpleNamespace(
        name="recall",
        description="Buscar memoria.",
        inputSchema={"type": "object", "properties": {"query": {"type": "string"}}},
    )
    tool_b = SimpleNamespace(name="capture", description="", inputSchema=None)
    listed = SimpleNamespace(tools=[tool_a, tool_b])
    session_ctx, _ = _make_session(listed)

    with (
        patch("mcp.client.streamable_http.streamable_http_client", _fake_http_ctx),
        patch("mcp.ClientSession", session_ctx),
    ):
        hub = McpToolHub("http://x:3200")
        out = await hub.discover()

    assert [t.name for t in out] == ["recall", "capture"]
    assert out[0].description == "Buscar memoria."
    assert out[1].input_schema == {"type": "object", "properties": {}}


@pytest.mark.asyncio
async def test_discover_returns_empty_on_failure():
    @asynccontextmanager
    async def _broken_ctx(*args, **kwargs):
        raise RuntimeError("nope")
        yield  # unreachable

    with patch("mcp.client.streamable_http.streamable_http_client", _broken_ctx):
        hub = McpToolHub("http://x:3200")
        out = await hub.discover()

    assert out == []


@pytest.mark.asyncio
async def test_call_extracts_text():
    text_content = SimpleNamespace(text='{"ok": true}')
    result = SimpleNamespace(content=[text_content])
    session_ctx, session = _make_session(SimpleNamespace(tools=[]), result)

    with (
        patch("mcp.client.streamable_http.streamable_http_client", _fake_http_ctx),
        patch("mcp.ClientSession", session_ctx),
    ):
        hub = McpToolHub("http://x:3200/mcp")
        out = await hub.call("recall", {"query": "foo"})

    assert out == '{"ok": true}'
    session.call_tool.assert_awaited_once_with("recall", {"query": "foo"})


@pytest.mark.asyncio
async def test_headers_and_timeout_reach_the_http_client():
    # misMEM remoto exige Authorization: con mcp 2 los headers viajan en el http_client.
    _HTTP_CLIENTS.clear()
    session_ctx, _ = _make_session(SimpleNamespace(tools=[]))
    with (
        patch("mcp.client.streamable_http.streamable_http_client", _fake_http_ctx),
        patch("mcp.ClientSession", session_ctx),
    ):
        hub = McpToolHub(
            "http://x:3200", timeout=7.0, headers={"Authorization": "Bearer t"}
        )
        await hub.discover()

    (http,) = _HTTP_CLIENTS
    assert http is not None
    assert http.headers["authorization"] == "Bearer t"
    assert http.timeout.connect == 7.0


def test_to_openai_tools_adapter():
    tools = [
        McpTool(name="capture", description="Save.", input_schema={"type": "object"}),
        McpTool(name="recall", description="", input_schema={}),
    ]
    out = to_openai_tools(tools)
    assert len(out) == 2
    assert out[0] == {
        "type": "function",
        "function": {
            "name": "capture",
            "description": "Save.",
            "parameters": {"type": "object"},
        },
    }
    assert out[1]["function"]["description"] == "recall"
    assert out[1]["function"]["parameters"] == {"type": "object", "properties": {}}


def test_url_normalization():
    hub1 = McpToolHub("http://x:3200")
    hub2 = McpToolHub("http://x:3200/mcp")
    hub3 = McpToolHub("http://x:3200/")
    assert hub1.url == "http://x:3200/mcp"
    assert hub2.url == "http://x:3200/mcp"
    assert hub3.url == "http://x:3200/mcp"
