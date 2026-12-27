"""Tests del LlmClient con httpx mockeado (respx)."""

from __future__ import annotations

import json

import httpx
import pytest
import respx

from daimon_core.config import LlmEndpoint
from daimon_core.llm_client import LlmClient, Message


def _sse_body(deltas: list[str]) -> bytes:
    lines: list[bytes] = []
    for d in deltas:
        chunk = {"choices": [{"delta": {"content": d}}]}
        lines.append(f"data: {json.dumps(chunk)}\n\n".encode())
    lines.append(b"data: [DONE]\n\n")
    return b"".join(lines)


@pytest.fixture
def endpoint() -> LlmEndpoint:
    return LlmEndpoint(base_url="http://fake/v1", model="qwen-test", api_key="sk-x")


@respx.mock
@pytest.mark.asyncio
async def test_stream_chat_yields_deltas(endpoint: LlmEndpoint) -> None:
    body = _sse_body(["hola", " ", "lucas"])
    route = respx.post("http://fake/v1/chat/completions").mock(
        return_value=httpx.Response(
            200, content=body, headers={"content-type": "text/event-stream"}
        )
    )
    client = LlmClient(endpoint)
    try:
        deltas = [
            d async for d in client.stream_chat([Message(role="user", content="hi")])
        ]
    finally:
        await client.aclose()

    assert deltas == ["hola", " ", "lucas"]
    assert route.called
    req = route.calls.last.request
    payload = json.loads(req.content)
    assert payload["model"] == "qwen-test"
    assert payload["stream"] is True
    assert req.headers["authorization"] == "Bearer sk-x"


@respx.mock
@pytest.mark.asyncio
async def test_stream_chat_raises_on_http_error(endpoint: LlmEndpoint) -> None:
    respx.post("http://fake/v1/chat/completions").mock(
        return_value=httpx.Response(500, text="boom")
    )
    client = LlmClient(endpoint)
    try:
        with pytest.raises(httpx.HTTPStatusError):
            async for _ in client.stream_chat([Message(role="user", content="hi")]):
                pass
    finally:
        await client.aclose()


@respx.mock
@pytest.mark.asyncio
async def test_stream_chat_skips_malformed_chunks(endpoint: LlmEndpoint) -> None:
    body = (
        b"data: not-json\n\n"
        b'data: {"choices":[{"delta":{}}]}\n\n'
        b'data: {"choices":[{"delta":{"content":"ok"}}]}\n\n'
        b"data: [DONE]\n\n"
    )
    respx.post("http://fake/v1/chat/completions").mock(
        return_value=httpx.Response(
            200, content=body, headers={"content-type": "text/event-stream"}
        )
    )
    client = LlmClient(endpoint)
    try:
        deltas = [
            d async for d in client.stream_chat([Message(role="user", content="hi")])
        ]
    finally:
        await client.aclose()
    assert deltas == ["ok"]


def test_serialize_tool_message() -> None:
    m = Message(role="tool", content="result", tool_call_id="call_1", name="recall")
    out = LlmClient._serialize_message(m)
    assert out == {
        "role": "tool",
        "content": "result",
        "tool_call_id": "call_1",
        "name": "recall",
    }


def test_serialize_assistant_with_tool_calls() -> None:
    m = Message(
        role="assistant",
        content="",
        tool_calls=[{"id": "x", "function": {"name": "y", "arguments": "{}"}}],
    )
    out = LlmClient._serialize_message(m)
    assert "tool_calls" in out
    assert out["tool_calls"][0]["id"] == "x"
