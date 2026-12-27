"""The raw model passthrough forwards an OpenAI payload untouched to the backend `model` names."""

from __future__ import annotations

import json
from types import SimpleNamespace

import httpx
from fastapi import FastAPI
from fastapi.testclient import TestClient

from daimon_host.backends.cloud import OpenAICompatBackend
from daimon_host.backends.llama_server import LlamaServerBackend
from daimon_host.backends.local_team import LocalTeamBackend
from daimon_host.backends.stub import StubBackend
from daimon_host.routes.models_routes import build_models_router, pick_backend, resolve_target


def _app(state, handler):
    transport = httpx.MockTransport(handler)
    app = FastAPI()
    app.include_router(build_models_router(state, client_factory=lambda: httpx.Client(transport=transport)))
    return TestClient(app)


def _state(local=None, cloud=None):
    return SimpleNamespace(
        local=local or LlamaServerBackend("http://llama.test/v1", "qwen3-vl-30b"),
        cloud_backend=cloud,
    )


def test_pick_backend_routes_by_model_name():
    cloud = OpenAICompatBackend("https://cloud.test/v1", "deepseek-chat", api_key="k")
    state = _state(cloud=cloud)
    assert pick_backend(state, None) is state.local
    assert pick_backend(state, "qwen3-vl-30b") is state.local
    assert pick_backend(state, "deepseek-chat") is cloud
    assert pick_backend(state, "gpt-9") is None


def test_resolve_target_accepts_any_model_the_active_cloud_serves():
    cloud = OpenAICompatBackend("https://cloud.test/v1", "deepseek-flash", api_key="k", provider_id="deepseek")
    state = _state(cloud=cloud)
    assert resolve_target(state, None) == (state.local, "qwen3-vl-30b")
    assert resolve_target(state, "local") == (state.local, "qwen3-vl-30b")
    assert resolve_target(state, "deepseek-flash") == (cloud, "deepseek-flash")
    # Otro modelo del mismo proveedor: sale por la nube con ese id, como en el chat,
    # y los alias viejos se traducen igual que allí.
    assert resolve_target(state, "deepseek-v4-pro") == (cloud, "deepseek-v4-pro")
    assert resolve_target(state, "deepseek-chat") == (cloud, "deepseek-v4-pro")
    assert resolve_target(state, "gpt-9") is None
    assert resolve_target(_state(), "deepseek-v4-pro") is None


def test_local_requests_go_without_reasoning_unless_asked():
    seen = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(json.loads(request.content))
        return httpx.Response(200, json={"choices": [{"message": {"content": "ok"}}]})

    client = _app(_state(), handler)
    client.post("/v1/models/chat/completions", json={"model": "local", "messages": [{"role": "user", "content": "q"}]})
    client.post(
        "/v1/models/chat/completions",
        json={
            "model": "local",
            "messages": [{"role": "user", "content": "q"}],
            "chat_template_kwargs": {"enable_thinking": True},
        },
    )
    assert seen[0]["chat_template_kwargs"] == {"enable_thinking": False}
    assert seen[1]["chat_template_kwargs"] == {"enable_thinking": True}


def test_raw_endpoint_carries_url_and_bearer():
    backend = OpenAICompatBackend("https://cloud.test/v1/", "m", api_key="k")
    assert backend.raw_endpoint() == (
        "https://cloud.test/v1/chat/completions",
        {"Content-Type": "application/json", "Authorization": "Bearer k"},
    )


def test_non_stream_payload_is_forwarded_verbatim_with_the_backend_model():
    seen = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen["url"] = str(request.url)
        seen["body"] = json.loads(request.content)
        return httpx.Response(200, json={"choices": [{"message": {"content": "[]"}}], "usage": {"prompt_tokens": 1}})

    client = _app(_state(), handler)
    resp = client.post(
        "/v1/models/chat/completions",
        json={
            "model": "",
            "messages": [
                {
                    "role": "user",
                    "content": [
                        {"type": "text", "text": "q"},
                        {"type": "image_url", "image_url": {"url": "data:image/png;base64,AA=="}},
                    ],
                }
            ],
            "response_format": {"type": "json_schema", "json_schema": {"name": "reply", "schema": {"type": "array"}}},
            "temperature": 0.15,
            "stream": False,
        },
    )
    assert resp.status_code == 200
    assert resp.json()["choices"][0]["message"]["content"] == "[]"
    assert seen["url"] == "http://llama.test/v1/chat/completions"
    assert seen["body"]["model"] == "qwen3-vl-30b"
    assert seen["body"]["response_format"]["json_schema"]["schema"] == {"type": "array"}
    assert seen["body"]["messages"][0]["content"][1]["type"] == "image_url"
    assert seen["body"]["temperature"] == 0.15


def test_stream_is_relayed_byte_for_byte():
    body = b'data: {"choices":[{"delta":{"content":"Ho"}}]}\n\ndata: {"choices":[{"delta":{"content":"la"}}]}\n\ndata: [DONE]\n\n'

    def handler(request: httpx.Request) -> httpx.Response:
        assert json.loads(request.content)["stream"] is True
        return httpx.Response(200, headers={"content-type": "text/event-stream"}, content=body)

    client = _app(_state(), handler)
    with client.stream(
        "POST", "/v1/models/chat/completions", json={"messages": [{"role": "user", "content": "q"}], "stream": True}
    ) as resp:
        assert resp.status_code == 200
        assert resp.headers["content-type"].startswith("text/event-stream")
        assert b"".join(resp.iter_bytes()) == body


def test_unknown_model_is_404_and_backend_without_endpoint_is_503():
    client = _app(_state(cloud=None), lambda request: httpx.Response(200, json={}))
    assert client.post("/v1/models/chat/completions", json={"model": "nope", "messages": []}).status_code == 404
    stub = _app(_state(local=StubBackend()), lambda request: httpx.Response(200, json={}))
    assert (
        stub.post("/v1/models/chat/completions", json={"messages": [{"role": "user", "content": "q"}]}).status_code
        == 503
    )


def test_upstream_failure_is_502_with_its_body():
    client = _app(_state(), lambda request: httpx.Response(500, text="slot busy"))
    resp = client.post("/v1/models/chat/completions", json={"messages": [{"role": "user", "content": "q"}]})
    assert resp.status_code == 502
    assert "slot busy" in resp.json()["detail"]
    stream = client.post(
        "/v1/models/chat/completions", json={"messages": [{"role": "user", "content": "q"}], "stream": True}
    )
    assert stream.status_code == 502


def test_unreachable_backend_is_502_and_the_client_is_closed():
    created: list[httpx.Client] = []

    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("refused", request=request)

    def client_factory() -> httpx.Client:
        made = httpx.Client(transport=httpx.MockTransport(handler))
        created.append(made)
        return made

    app = FastAPI()
    app.include_router(build_models_router(_state(), client_factory=client_factory))
    client = TestClient(app)

    resp = client.post("/v1/models/chat/completions", json={"messages": [{"role": "user", "content": "q"}]})
    assert resp.status_code == 502
    assert "unreachable" in resp.json()["detail"]

    stream = client.post(
        "/v1/models/chat/completions",
        json={"messages": [{"role": "user", "content": "q"}], "stream": True},
    )
    assert stream.status_code == 502
    assert "unreachable" in stream.json()["detail"]

    assert created
    assert all(made.is_closed for made in created)


def test_non_json_200_body_is_502():
    client = _app(_state(), lambda request: httpx.Response(200, text="<html>oops</html>"))
    resp = client.post("/v1/models/chat/completions", json={"messages": [{"role": "user", "content": "q"}]})
    assert resp.status_code == 502
    assert "non-JSON" in resp.json()["detail"]


def test_the_local_team_forwards_to_its_primary_model():
    # 30/10: con el equipo local (Gemma + auxiliar) la puerta cruda daba 503 "exposes no
    # OpenAI endpoint", y Proyectos no podía contestar nada.
    primary = LlamaServerBackend("http://llama.test/v1", "gemma4-e4b")
    helper = OpenAICompatBackend("http://helper.test/v1", "daimon-helper")
    seen: dict = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen["url"] = str(request.url)
        seen["model"] = json.loads(request.content)["model"]
        return httpx.Response(200, json={"choices": []})

    client = _app(_state(local=LocalTeamBackend(primary, helper)), handler)
    reply = client.post(
        "/v1/models/chat/completions",
        json={"model": "gemma4-e4b", "messages": [{"role": "user", "content": "hola"}]},
    )

    assert reply.status_code == 200
    assert seen == {"url": "http://llama.test/v1/chat/completions", "model": "gemma4-e4b"}
