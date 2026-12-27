"""Cliente OpenAI-compat mínimo.

Habla con cualquier endpoint compatible (vLLM local, OpenRouter, etc.).
"""

from __future__ import annotations

import json
from collections.abc import AsyncIterator, Callable
from dataclasses import dataclass, field
from typing import Any

import httpx

from .config import LlmEndpoint


@dataclass
class Message:
    role: str  # "system" | "user" | "assistant" | "tool"
    content: str
    tool_calls: list[dict[str, Any]] = field(default_factory=list)
    tool_call_id: str | None = None
    name: str | None = None


@dataclass
class ToolCallResult:
    content: str
    tool_calls: list[dict[str, Any]]
    finish_reason: str


@dataclass
class _StreamingToolCall:
    id: str = ""
    type: str = "function"
    name: str = ""
    arguments: list[str] = field(default_factory=list)


class LlmClient:
    def __init__(self, endpoint: LlmEndpoint, timeout: float = 60.0) -> None:
        self.endpoint = endpoint
        self._client = httpx.AsyncClient(timeout=timeout)

    async def aclose(self) -> None:
        await self._client.aclose()

    def _headers(self) -> dict[str, str]:
        return {"Content-Type": "application/json", **self.endpoint.auth_headers()}

    @staticmethod
    def _serialize_message(m: Message) -> dict[str, Any]:
        out: dict[str, Any] = {"role": m.role, "content": m.content}
        if m.tool_calls:
            out["tool_calls"] = m.tool_calls
        if m.tool_call_id is not None:
            out["tool_call_id"] = m.tool_call_id
        if m.name is not None:
            out["name"] = m.name
        return out

    async def stream_chat(
        self,
        messages: list[Message],
        temperature: float = 0.7,
        max_tokens: int = 1024,
    ) -> AsyncIterator[str]:
        """Streamea deltas de tokens. Endpoint debe ser OpenAI-compat con SSE."""
        payload = self._chat_payload(
            messages=messages,
            temperature=temperature,
            max_tokens=max_tokens,
            stream=True,
        )
        async for chunk in self._iter_chat_chunks(payload):
            delta = _content_delta(chunk)
            if delta:
                yield delta

    async def stream_chat_with_tools(
        self,
        messages: list[Message],
        tools: list[dict[str, Any]],
        temperature: float = 0.3,
        max_tokens: int = 1024,
        tool_choice: str = "auto",
        on_delta: Callable[[str], None] | None = None,
    ) -> ToolCallResult:
        """Streamea contenido y acumula tool_calls del protocolo OpenAI."""
        payload = self._chat_payload(
            messages=messages,
            temperature=temperature,
            max_tokens=max_tokens,
            stream=True,
        )
        if tools:
            payload["tools"] = tools
            payload["tool_choice"] = tool_choice

        content_parts: list[str] = []
        tool_calls: dict[int, _StreamingToolCall] = {}
        finish_reason = ""

        async for chunk in self._iter_chat_chunks(payload):
            choice = _first_choice(chunk)
            finish_reason = str(choice.get("finish_reason") or finish_reason)
            delta = choice.get("delta") if isinstance(choice, dict) else None
            if not isinstance(delta, dict):
                continue
            content = delta.get("content")
            if isinstance(content, str) and content:
                content_parts.append(content)
                if on_delta is not None:
                    on_delta(content)
            _accumulate_tool_calls(delta, tool_calls)

        return ToolCallResult(
            content="".join(content_parts),
            tool_calls=_materialize_tool_calls(tool_calls),
            finish_reason=finish_reason,
        )

    def _chat_payload(
        self,
        messages: list[Message],
        temperature: float,
        max_tokens: int,
        stream: bool,
    ) -> dict[str, Any]:
        return {
            "model": self.endpoint.model,
            "messages": [self._serialize_message(m) for m in messages],
            "temperature": temperature,
            "max_tokens": max_tokens,
            "stream": stream,
        }

    async def _iter_chat_chunks(
        self,
        payload: dict[str, Any],
    ) -> AsyncIterator[dict[str, Any]]:
        url = self.endpoint.base_url.rstrip("/") + "/chat/completions"
        async with self._client.stream(
            "POST", url, json=payload, headers=self._headers()
        ) as r:
            r.raise_for_status()
            async for line in r.aiter_lines():
                if not line or not line.startswith("data:"):
                    continue
                data = line[5:].strip()
                if data == "[DONE]":
                    break
                try:
                    chunk = json.loads(data)
                except ValueError:
                    continue
                if isinstance(chunk, dict):
                    yield chunk


def _first_choice(chunk: dict[str, Any]) -> dict[str, Any]:
    choices = chunk.get("choices")
    if not isinstance(choices, list) or not choices:
        return {}
    choice = choices[0]
    return choice if isinstance(choice, dict) else {}


def _content_delta(chunk: dict[str, Any]) -> str:
    choice = _first_choice(chunk)
    delta = choice.get("delta")
    if not isinstance(delta, dict):
        return ""
    content = delta.get("content")
    return content if isinstance(content, str) else ""


def _accumulate_tool_calls(
    delta: dict[str, Any],
    tool_calls: dict[int, _StreamingToolCall],
) -> None:
    raw_calls = delta.get("tool_calls")
    if not isinstance(raw_calls, list):
        return
    for raw_call in raw_calls:
        if not isinstance(raw_call, dict):
            continue
        index = int(raw_call.get("index", len(tool_calls)))
        call = tool_calls.setdefault(index, _StreamingToolCall())
        if raw_call.get("id"):
            call.id = str(raw_call["id"])
        if raw_call.get("type"):
            call.type = str(raw_call["type"])
        fn = raw_call.get("function")
        if not isinstance(fn, dict):
            continue
        if fn.get("name"):
            call.name += str(fn["name"])
        if "arguments" in fn:
            call.arguments.append(str(fn.get("arguments") or ""))


def _materialize_tool_calls(
    tool_calls: dict[int, _StreamingToolCall],
) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    for index in sorted(tool_calls):
        call = tool_calls[index]
        out.append(
            {
                "id": call.id,
                "type": call.type or "function",
                "function": {
                    "name": call.name,
                    "arguments": "".join(call.arguments),
                },
            }
        )
    return out
