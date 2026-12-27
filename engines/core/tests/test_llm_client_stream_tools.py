"""Tests para streaming de tool-calling en LlmClient."""

from __future__ import annotations

import json

import httpx
import pytest
import respx

from daimon_core.config import LlmEndpoint
from daimon_core.llm_client import LlmClient, Message


def _sse(*chunks: dict) -> bytes:
    lines = [f"data: {json.dumps(chunk)}" for chunk in chunks]
    lines.append("data: [DONE]")
    return ("\n\n".join(lines) + "\n\n").encode()


@pytest.mark.asyncio
async def test_stream_chat_with_tools_sends_auth_and_tools() -> None:
    """`daimon chat --tools` usa este path: tambien tiene que ir con auth."""
    endpoint = LlmEndpoint(base_url="http://fake/v1", model="m", api_key="sk-tools")
    client = LlmClient(endpoint)
    tools = [{"type": "function", "function": {"name": "recall"}}]

    with respx.mock(base_url="http://fake/v1") as mock:
        route = mock.post("/chat/completions").mock(
            return_value=httpx.Response(
                200,
                content=_sse({"choices": [{"delta": {"content": "ok"}}]}),
            )
        )
        await client.stream_chat_with_tools(
            [Message(role="user", content="hi")],
            tools=tools,
        )
    await client.aclose()

    request = route.calls.last.request
    assert request.headers["authorization"] == "Bearer sk-tools"
    payload = json.loads(request.content)
    assert payload["tools"] == tools
    assert payload["tool_choice"] == "auto"
    assert payload["stream"] is True


@pytest.mark.asyncio
async def test_stream_chat_with_tools_streams_content() -> None:
    endpoint = LlmEndpoint(base_url="http://fake/v1", model="m", api_key=None)
    client = LlmClient(endpoint)
    body = _sse(
        {"choices": [{"delta": {"content": "ho"}, "finish_reason": None}]},
        {"choices": [{"delta": {"content": "la"}, "finish_reason": "stop"}]},
    )
    deltas: list[str] = []

    with respx.mock(base_url="http://fake/v1") as mock:
        mock.post("/chat/completions").mock(
            return_value=httpx.Response(200, content=body)
        )
        out = await client.stream_chat_with_tools(
            [Message(role="user", content="hi")],
            tools=[],
            on_delta=deltas.append,
        )
    await client.aclose()

    assert out.content == "hola"
    assert out.tool_calls == []
    assert out.finish_reason == "stop"
    assert deltas == ["ho", "la"]


@pytest.mark.asyncio
async def test_stream_chat_with_tools_accumulates_tool_calls() -> None:
    endpoint = LlmEndpoint(base_url="http://fake/v1", model="m", api_key=None)
    client = LlmClient(endpoint)
    body = _sse(
        {
            "choices": [
                {
                    "delta": {
                        "tool_calls": [
                            {
                                "index": 0,
                                "id": "call_1",
                                "type": "function",
                                "function": {
                                    "name": "recall",
                                    "arguments": '{"query"',
                                },
                            }
                        ]
                    },
                    "finish_reason": None,
                }
            ]
        },
        {
            "choices": [
                {
                    "delta": {
                        "tool_calls": [
                            {"index": 0, "function": {"arguments": ': "foo"}'}}
                        ]
                    },
                    "finish_reason": "tool_calls",
                }
            ]
        },
    )

    with respx.mock(base_url="http://fake/v1") as mock:
        mock.post("/chat/completions").mock(
            return_value=httpx.Response(200, content=body)
        )
        out = await client.stream_chat_with_tools(
            [Message(role="user", content="hi")],
            tools=[{"type": "function", "function": {"name": "recall"}}],
        )
    await client.aclose()

    assert out.content == ""
    assert out.finish_reason == "tool_calls"
    assert out.tool_calls == [
        {
            "id": "call_1",
            "type": "function",
            "function": {"name": "recall", "arguments": '{"query": "foo"}'},
        }
    ]
