"""Cliente de modelo OpenAI-compatible con streaming para Hablationx.

Habla con llama-server local y con cualquier proveedor OpenAI-compatible (DeepSeek, OpenRouter,
etc.) usando el mismo `AgentEndpoint` que ya resuelve Daimon. Lo importante para Hablationx es que
sea streaming de verdad: el texto y las llamadas a herramientas se entregan apenas llegan, sin
esperar a que termine la respuesta entera, y se puede cancelar en cualquier momento cancelando
la tarea que lo consume.
"""

from __future__ import annotations

import contextlib
import json
import logging
from collections.abc import AsyncIterator
from dataclasses import dataclass
from typing import Any, Protocol

import httpx

from ..agents.endpoints import AgentEndpoint
from .protocol import StreamDone, TextDelta, ToolCallDone, Usage, parse_tool_arguments

logger = logging.getLogger("daimon-host.hablationx")


@dataclass
class _ToolCallDelta:
    """Fragmento de tool call; el ensamblado vive en `StreamingClient`."""

    index: int
    id: str = ""
    type: str = "function"
    function: dict[str, Any] | None = None


RawModelEvent = TextDelta | _ToolCallDelta | StreamDone


class ModelClient(Protocol):
    """Lo que el bucle de sesión necesita de un modelo (lo envuelve `StreamingClient`)."""

    def stream(
        self,
        messages: list[dict[str, Any]],
        tools: list[dict[str, Any]],
        *,
        model_speed: str = "default",
    ) -> AsyncIterator[Any]: ...


@dataclass
class _PendingCall:
    call_id: str = ""
    name: str = ""
    arguments: str = ""
    emitted: bool = False


class OpenAICompatModel:
    """Cliente de `/chat/completions` con `stream: true`.

    `transport` permite inyectar `httpx.MockTransport` en tests sin red.
    """

    def __init__(
        self,
        endpoint: AgentEndpoint,
        *,
        max_tokens: int = 1536,
        timeout: float = 120.0,
        transport: httpx.AsyncBaseTransport | None = None,
        client: httpx.AsyncClient | None = None,
    ) -> None:
        self.endpoint = endpoint
        self.max_tokens = max_tokens
        # Muse Ember razona por dentro: con el razonamiento libre se gastaba todo el tope pensando y el turno
        # terminaba sin texto ni herramientas (17/12). «low» lo achica; «none» lo rechaza («Reasoning is
        # mandatory»). Si el proveedor no lo acepta, se deja de mandar.
        self.reasoning_effort: str | None = "low"
        self.timeout = timeout
        self._transport = transport
        self._client = client

    def _payload(
        self,
        messages: list[dict[str, Any]],
        tools: list[dict[str, Any]],
        model_speed: str,
    ) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "model": self.endpoint.model,
            "messages": messages,
            "stream": True,
            "tools": tools,
            "tool_choice": "auto",
            self.endpoint.max_tokens_param: self.max_tokens,
        }
        if model_speed == "fastest":
            payload["temperature"] = 0
        if self.endpoint.parallel_tool_calls:
            payload["parallel_tool_calls"] = True
        if self.reasoning_effort:
            payload["reasoning_effort"] = self.reasoning_effort
        if self.endpoint.extra_body:
            payload.update(self.endpoint.extra_body)
        return payload

    async def stream(
        self,
        messages: list[dict[str, Any]],
        tools: list[dict[str, Any]],
        *,
        model_speed: str = "default",
    ) -> AsyncIterator[RawModelEvent]:
        url = f"{self.endpoint.base_url.rstrip('/')}/chat/completions"
        headers = {"Content-Type": "application/json", **self.endpoint.auth_headers()}
        payload = self._payload(messages, tools, model_speed)
        client = self._client
        owned = client is None
        if client is None:
            client = httpx.AsyncClient(transport=self._transport, timeout=httpx.Timeout(self.timeout, connect=15.0))
        try:
            async with client.stream("POST", url, headers=headers, json=payload) as response:
                if response.status_code == 400 and "reasoning_effort" in payload:
                    body = (await response.aread()).decode("utf-8", errors="replace")[:500]
                    if "reasoning" not in body.lower():
                        raise RuntimeError(f"el modelo contestó 400: {body}")
                    logger.info("hablationx: el proveedor no acepta reasoning_effort; sigo sin pedirlo")
                    self.reasoning_effort = None
                    retry = self.stream(messages, tools, model_speed=model_speed)
                    async with contextlib.aclosing(retry) as items:
                        async for item in items:
                            yield item
                    return
                if response.status_code >= 400:
                    body = (await response.aread()).decode("utf-8", errors="replace")[:500]
                    raise RuntimeError(f"el modelo contestó {response.status_code}: {body}")
                async for line in response.aiter_lines():
                    if not line:
                        continue
                    if not line.startswith("data:"):
                        continue
                    data = line[5:].strip()
                    if data == "[DONE]":
                        break
                    try:
                        chunk = json.loads(data)
                    except ValueError as exc:
                        logger.debug("hablationx: chunk SSE ilegible, lo salteo: %s", exc)
                        continue
                    for item in parse_chunk(chunk):
                        yield item
        finally:
            if owned:
                await client.aclose()


def parse_chunk(chunk: dict[str, Any]) -> list[RawModelEvent]:
    """Traduce un chunk SSE de OpenAI a eventos internos (función pura, fácil de testear)."""
    events: list[RawModelEvent] = []
    usage = chunk.get("usage")
    if isinstance(usage, dict):
        events.append(
            StreamDone(
                reason="usage",
                usage=Usage(
                    input_tokens=int(usage.get("prompt_tokens") or 0),
                    output_tokens=int(usage.get("completion_tokens") or 0),
                ),
            )
        )
    for choice in chunk.get("choices") or []:
        delta = choice.get("delta") or {}
        content = delta.get("content")
        if isinstance(content, str) and content:
            events.append(TextDelta(content))
        for call in delta.get("tool_calls") or []:
            index = int(call.get("index") or 0)
            function = call.get("function") if isinstance(call.get("function"), dict) else {}
            events.append(
                _ToolCallDelta(
                    index=index,
                    id=str(call.get("id") or ""),
                    function={"name": function.get("name", ""), "arguments": function.get("arguments", "")},
                )
            )
        finish = choice.get("finish_reason")
        if finish:
            events.append(StreamDone(reason=str(finish)))
    return events


class StreamingClient:
    """Envuelve un `ModelClient` y ensambla los fragmentos de tool calls en llamadas completas.

    Emite `ToolCallDone` apenas los argumentos son un JSON completo, sin esperar el fin del
    stream: así el gesto se ejecuta mientras el modelo sigue hablando o pensando el siguiente.
    """

    def __init__(self, model: ModelClient) -> None:
        self.model = model

    async def stream(
        self,
        messages: list[dict[str, Any]],
        tools: list[dict[str, Any]],
        *,
        model_speed: str = "default",
    ) -> AsyncIterator[TextDelta | ToolCallDone | StreamDone]:
        pending: dict[int, _PendingCall] = {}
        final = StreamDone()
        raw = self.model.stream(messages, tools, model_speed=model_speed)
        async for item in raw:
            if isinstance(item, TextDelta):
                yield item
            elif isinstance(item, StreamDone):
                if item.usage is not None:
                    final = StreamDone(reason=final.reason, usage=item.usage)
                else:
                    final = StreamDone(reason=item.reason, usage=final.usage)
            elif isinstance(item, ToolCallDone):
                pending_key = len(pending) + 1000
                pending[pending_key] = _PendingCall(
                    call_id=item.call_id or f"call_{pending_key}",
                    name=item.name,
                    arguments=item.arguments,
                    emitted=True,
                )
                yield item
            elif isinstance(item, _ToolCallDelta):
                slot = pending.setdefault(item.index, _PendingCall())
                fn = item.function or {}
                if item.id:
                    slot.call_id = str(item.id)
                if isinstance(fn.get("name"), str):
                    slot.name += fn["name"]
                if isinstance(fn.get("arguments"), str):
                    slot.arguments += fn["arguments"]
                if not slot.emitted and slot.name:
                    parsed = _complete_json(slot.arguments)
                    if parsed is not None:
                        slot.emitted = True
                        yield ToolCallDone(
                            call_id=slot.call_id or f"call_{item.index}",
                            name=slot.name,
                            arguments=slot.arguments,
                        )
        for slot in pending.values():
            if not slot.emitted and slot.name:
                slot.emitted = True
                yield ToolCallDone(
                    call_id=slot.call_id or "call_end",
                    name=slot.name,
                    arguments=slot.arguments,
                )
        yield final


def _complete_json(raw: str) -> dict[str, Any] | None:
    """El JSON de argumentos si ya está entero; None si todavía no."""
    if not raw.strip():
        return None
    try:
        value = json.loads(raw)
    except ValueError:
        return None
    return value if isinstance(value, dict) else None


def validate_tool_arguments(raw: str) -> tuple[dict[str, Any], str | None]:
    """Argumentos parseados y error legible si no son un objeto JSON."""
    parsed = parse_tool_arguments(raw)
    if not parsed and raw.strip() not in ("", "{}"):
        return {}, f"argumentos inválidos: {raw[:120]}"
    return parsed, None
