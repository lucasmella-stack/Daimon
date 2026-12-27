"""Tests del MemoryClient con tool_caller inyectado y httpx mockeado.

Tras refactor M3.1: tool_caller retorna `str` (texto JSON), no `CallToolResult`.
Mucho más simple y desacoplado del SDK MCP.
"""

from __future__ import annotations

import json
from typing import Any

import httpx
import pytest
import respx

from daimon_core.config import MemoryEndpoint
from daimon_core.memory_client import MemoryClient, RecallHit


@pytest.fixture
def endpoint() -> MemoryEndpoint:
    return MemoryEndpoint(url="http://fake:3200")


@pytest.mark.asyncio
async def test_healthz_carries_auth_header() -> None:
    """misMEM remoto exige Authorization; sin esto el healthcheck da 401."""
    authed = MemoryEndpoint(url="http://fake:3200", auth="Basic abc123")
    with respx.mock(base_url=authed.url) as router:
        route = router.get("/healthz").mock(
            return_value=httpx.Response(200, json={"status": "ok"})
        )
        client = MemoryClient(authed, tool_caller=_unused)
        try:
            await client.healthy()
        finally:
            await client.aclose()

    assert route.calls.last.request.headers["authorization"] == "Basic abc123"


@pytest.mark.asyncio
async def test_mcp_hub_receives_auth_headers() -> None:
    """El hub MCP (recall/capture) tiene que salir con el mismo auth que el healthz."""
    authed = MemoryEndpoint(url="http://fake:3200", auth="Basic abc123")
    client = MemoryClient(authed, tool_caller=_unused)
    try:
        assert client._hub.headers == {"Authorization": "Basic abc123"}
    finally:
        await client.aclose()


@pytest.mark.asyncio
async def test_no_auth_header_when_endpoint_is_keyless(
    endpoint: MemoryEndpoint,
) -> None:
    with respx.mock(base_url=endpoint.url) as router:
        route = router.get("/healthz").mock(
            return_value=httpx.Response(200, json={"status": "ok"})
        )
        client = MemoryClient(endpoint, tool_caller=_unused)
        try:
            await client.healthy()
        finally:
            await client.aclose()

    assert "authorization" not in route.calls.last.request.headers
    assert client._hub.headers == {}


@pytest.mark.asyncio
async def test_healthy_true(endpoint: MemoryEndpoint) -> None:
    with respx.mock(base_url=endpoint.url) as router:
        router.get("/healthz").mock(
            return_value=httpx.Response(200, json={"status": "ok"})
        )
        client = MemoryClient(endpoint, tool_caller=_unused)
        try:
            assert await client.healthy() is True
        finally:
            await client.aclose()


@pytest.mark.asyncio
async def test_healthy_false_on_bad_status(endpoint: MemoryEndpoint) -> None:
    with respx.mock(base_url=endpoint.url) as router:
        router.get("/healthz").mock(return_value=httpx.Response(500))
        client = MemoryClient(endpoint, tool_caller=_unused)
        try:
            assert await client.healthy() is False
        finally:
            await client.aclose()


@pytest.mark.asyncio
async def test_healthy_false_on_bad_payload(endpoint: MemoryEndpoint) -> None:
    with respx.mock(base_url=endpoint.url) as router:
        router.get("/healthz").mock(
            return_value=httpx.Response(200, json={"status": "down"})
        )
        client = MemoryClient(endpoint, tool_caller=_unused)
        try:
            assert await client.healthy() is False
        finally:
            await client.aclose()


@pytest.mark.asyncio
async def test_capture_invokes_tool_caller(endpoint: MemoryEndpoint) -> None:
    calls: list[tuple[str, dict[str, Any]]] = []

    async def fake(name: str, args: dict[str, Any]) -> str:
        calls.append((name, args))
        return ""

    client = MemoryClient(endpoint, tool_caller=fake)
    try:
        ok = await client.capture(scope="daimon/test", body="lorem")
    finally:
        await client.aclose()

    assert ok is True
    assert calls == [("capture", {"scope": "daimon/test", "body": "lorem"})]


@pytest.mark.asyncio
async def test_capture_returns_false_on_error(endpoint: MemoryEndpoint) -> None:
    async def boom(name: str, args: dict[str, Any]) -> str:
        raise RuntimeError("nope")

    client = MemoryClient(endpoint, tool_caller=boom)
    try:
        assert await client.capture(scope="s", body="b") is False
    finally:
        await client.aclose()


@pytest.mark.asyncio
async def test_recall_parses_hits(endpoint: MemoryEndpoint) -> None:
    async def fake(name: str, args: dict[str, Any]) -> str:
        assert name == "recall"
        assert args == {"query": "q", "limit": 3, "scope": "s"}
        return json.dumps(
            {
                "hits": [
                    {"scope": "s", "body": "uno", "score": 0.9},
                    {"scope": "s", "body": "dos", "score": 0.5},
                ]
            }
        )

    client = MemoryClient(endpoint, tool_caller=fake)
    try:
        hits = await client.recall("q", scope="s", limit=3)
    finally:
        await client.aclose()

    assert hits == [
        RecallHit(scope="s", body="uno", score=0.9),
        RecallHit(scope="s", body="dos", score=0.5),
    ]


@pytest.mark.asyncio
async def test_recall_returns_empty_on_invalid_payload(
    endpoint: MemoryEndpoint,
) -> None:
    async def fake(name: str, args: dict[str, Any]) -> str:
        return "not-json"

    client = MemoryClient(endpoint, tool_caller=fake)
    try:
        hits = await client.recall("q")
    finally:
        await client.aclose()
    assert hits == []


@pytest.mark.asyncio
async def test_recall_returns_empty_on_error(endpoint: MemoryEndpoint) -> None:
    async def boom(name: str, args: dict[str, Any]) -> str:
        raise RuntimeError("nope")

    client = MemoryClient(endpoint, tool_caller=boom)
    try:
        assert await client.recall("q") == []
    finally:
        await client.aclose()


async def _unused(name: str, args: dict[str, Any]) -> str:
    raise AssertionError("tool_caller no debería invocarse en este test")
