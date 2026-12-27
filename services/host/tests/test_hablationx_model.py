"""Streaming del modelo: SSE incremental, ensamblado de tool calls y cancelación."""

from __future__ import annotations

import asyncio
import json

import httpx
import pytest

from daimon_host.agents.endpoints import AgentEndpoint
from daimon_host.hablationx.model import OpenAICompatModel, StreamingClient, validate_tool_arguments
from daimon_host.hablationx.protocol import StreamDone, TextDelta, ToolCallDone


def test_parsea_sse_con_texto_y_tool_call_fragmentado():
    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content)
        assert body["stream"] is True and body["model"] == "demo"
        assert body["temperature"] == 0
        assert request.headers["authorization"] == "Bearer k"
        chunks = [
            {"choices": [{"delta": {"content": "Miro"}}]},
            {"choices": [{"delta": {"content": " la pantalla"}}]},
            {
                "choices": [
                    {
                        "delta": {
                            "tool_calls": [
                                {
                                    "index": 0,
                                    "id": "c1",
                                    "type": "function",
                                    "function": {"name": "click", "arguments": '{"x": 10,'},
                                }
                            ]
                        }
                    }
                ]
            },
            {"choices": [{"delta": {"tool_calls": [{"index": 0, "function": {"arguments": ' "y": 20}'}}]}}]},
            {"choices": [{"delta": {}, "finish_reason": "tool_calls"}]},
            {"choices": [], "usage": {"prompt_tokens": 11, "completion_tokens": 7}},
        ]
        lines = "".join(f"data: {json.dumps(c)}\n\n" for c in chunks) + "data: [DONE]\n\n"
        return httpx.Response(200, content=lines.encode(), headers={"content-type": "text/event-stream"})

    endpoint = AgentEndpoint(base_url="http://demo.test/v1", model="demo", api_key="k")
    model = OpenAICompatModel(endpoint, transport=httpx.MockTransport(handler))

    async def collect():
        client = StreamingClient(model)
        return [item async for item in client.stream([{"role": "user", "content": "hola"}], [], model_speed="fastest")]

    items = asyncio.run(collect())
    text = "".join(item.text for item in items if isinstance(item, TextDelta))
    calls = [item for item in items if isinstance(item, ToolCallDone)]
    assert text == "Miro la pantalla"
    assert len(calls) == 1
    assert calls[0].name == "click" and calls[0].call_id == "c1"
    assert json.loads(calls[0].arguments) == {"x": 10, "y": 20}
    done = [item for item in items if isinstance(item, StreamDone)]
    assert done and done[-1].usage is not None and done[-1].usage.output_tokens == 7


def test_tool_call_se_emite_apenas_esta_completo_sin_esperar_el_fin():
    order: list[str] = []

    class FakeModel:
        async def stream(self, messages, tools, *, model_speed="default"):
            from daimon_host.hablationx.model import _ToolCallDelta

            yield _ToolCallDelta(index=0, id="a", function={"name": "say", "arguments": '{"text":'})
            yield _ToolCallDelta(index=0, function={"arguments": '"hola"}'})
            order.append("raw_after_call")
            yield TextDelta("después")
            yield StreamDone(reason="stop")

    async def collect():
        client = StreamingClient(FakeModel())
        out = []
        async for item in client.stream([], []):
            if isinstance(item, ToolCallDone):
                order.append("call")
            out.append(item)
        return out

    items = asyncio.run(collect())
    calls = [item for item in items if isinstance(item, ToolCallDone)]
    assert len(calls) == 1 and calls[0].arguments == '{"text":"hola"}'
    assert order == ["call", "raw_after_call"]
    assert any(isinstance(item, TextDelta) and item.text == "después" for item in items)


def test_error_http_sale_como_excepcion_legible():
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(500, content=b"sin modelo")

    endpoint = AgentEndpoint(base_url="http://demo.test/v1", model="demo")
    model = OpenAICompatModel(endpoint, transport=httpx.MockTransport(handler))

    async def run():
        async for _ in model.stream([], []):
            pass

    with pytest.raises(RuntimeError, match="500"):
        asyncio.run(run())


def test_validate_tool_arguments():
    assert validate_tool_arguments('{"x": 1}') == ({"x": 1}, None)
    assert validate_tool_arguments("no es json")[0] == {}
    assert "inválidos" in validate_tool_arguments("no es json")[1]


def _sse(*chunks):
    lines = "".join(f"data: {json.dumps(c)}\n\n" for c in chunks) + "data: [DONE]\n\n"
    return httpx.Response(200, content=lines.encode(), headers={"content-type": "text/event-stream"})


# 17/12: con 512 tokens y el razonamiento libre, Muse Ember se gastaba el tope pensando y no contestaba nada.
def test_pide_razonar_poco_con_un_tope_holgado():
    bodies = []

    def handler(request):
        bodies.append(json.loads(request.content))
        return _sse({"choices": [{"delta": {"content": "ok"}, "finish_reason": "stop"}]})

    model = OpenAICompatModel(
        AgentEndpoint(base_url="http://x.test/v1", model="m", api_key="k"), transport=httpx.MockTransport(handler)
    )

    async def run():
        return [item async for item in model.stream([{"role": "user", "content": "hola"}], [])]

    asyncio.run(run())
    assert bodies[0]["reasoning_effort"] == "low"
    assert bodies[0]["max_tokens"] >= 1024


def test_si_el_proveedor_no_acepta_razonar_poco_reintenta_sin_pedirlo():
    bodies = []

    def handler(request):
        body = json.loads(request.content)
        bodies.append(body)
        if "reasoning_effort" in body:
            return httpx.Response(400, json={"error": {"message": "Unrecognized request argument: reasoning_effort"}})
        return _sse({"choices": [{"delta": {"content": "ok"}, "finish_reason": "stop"}]})

    model = OpenAICompatModel(
        AgentEndpoint(base_url="http://x.test/v1", model="m", api_key="k"), transport=httpx.MockTransport(handler)
    )

    async def run():
        first = [item async for item in model.stream([{"role": "user", "content": "hola"}], [])]
        second = [item async for item in model.stream([{"role": "user", "content": "hola"}], [])]
        return first, second

    first, second = asyncio.run(run())
    assert any(isinstance(item, TextDelta) for item in first) and any(isinstance(item, TextDelta) for item in second)
    assert ["reasoning_effort" in body for body in bodies] == [True, False, False]
