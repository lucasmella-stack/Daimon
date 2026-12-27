"""Ollama as a local provider next to llama-server, never both in memory.

The fakes reproduce what Ollama 0.40.13 answered on 2026-11-01 (see
«local-provider-ollama» §1): `/v1/models` lists every
tag without capabilities, `/api/show` carries them, `/api/ps` says what is
loaded, an unknown `model` is a 404 and `chat_template_kwargs` is ignored.
"""

from __future__ import annotations

from types import SimpleNamespace

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from daimon_host import local_model
from daimon_host.backends import factory
from daimon_host.backends.base import ChatMessage
from daimon_host.backends.cloud import CloudBackendError
from daimon_host.backends.llama_server import LlamaServerBackend
from daimon_host.backends.local_switch import (
    LocalSwitchBackend,
    LocalSwitchError,
    read_selection,
    write_selection,
)
from daimon_host.backends.ollama import OllamaBackend, daimon_id, tag_of
from daimon_host.routes.local_models_routes import build_local_models_router
from daimon_host.routes.models_routes import build_models_router, resolve_target

CAPS = {
    "gemma4:e2b": ["completion", "vision", "audio", "tools", "thinking"],
    "phi4-mini:3.8b": ["completion", "tools"],
    "nomic-embed-text:latest": ["embedding"],
}


class FakeOllama:
    """`OllamaClient` without a network: what is installed and what is loaded."""

    root = "http://ollama.test"

    def __init__(self, loaded=()):
        self.loaded = list(loaded)
        self.calls: list[tuple[str, str]] = []

    def version(self):
        return "0.40.13"

    def tags(self):
        return [{"name": tag, "digest": tag, "size": 1000, "details": {"family": tag.split(":")[0]}} for tag in CAPS]

    def ps(self):
        return [{"name": tag, "size": 1000, "size_vram": 600, "context_length": 32768} for tag in self.loaded]

    def show(self, tag, digest=None):
        return {"capabilities": CAPS.get(tag, [])}

    def capabilities(self, tag):
        return CAPS.get(tag, [])

    def unload(self, tag):
        self.calls.append(("unload", tag))
        self.loaded = [t for t in self.loaded if t != tag]
        return True

    def warm(self, tag, timeout=300.0):
        self.calls.append(("warm", tag))
        self.loaded.append(tag)
        return True


class FakeControl:
    """The `llm` service through the launcher: running or not, and who owns it."""

    def __init__(self, running=True, foreign=False):
        self.is_running = running
        self.foreign = foreign
        self.calls: list[str] = []

    def running(self):
        return self.is_running

    def stop(self, timeout=30.0):
        self.calls.append("stop")
        if self.foreign:
            return ":8000 sigue ocupado por un llama-server que no arrancó Daimon"
        self.is_running = False
        return None

    def start(self, timeout=300.0):
        self.calls.append("start")
        self.is_running = True
        return None


def _llama(monkeypatch=None):
    backend = LlamaServerBackend(
        "http://llama.test/v1",
        "qwen3-vl-30b",
        post_fn=lambda u, h, p: {"model": "qwen3-vl-30b", "choices": [{"message": {"content": "llama"}}]},
    )
    backend.served_status = lambda: {"ready": True, "served": "gemma4-e4b"}
    return backend


def _switch(provider="llama-server", tag=None, loaded=(), control=None):
    return LocalSwitchBackend(
        _llama(),
        provider=provider,
        ollama_tag=tag,
        ollama=FakeOllama(loaded),
        control=control or FakeControl(running=provider == "llama-server"),
        persist=False,
    )


def _msgs(text="hola"):
    return [ChatMessage(role="user", content=text)]


# -- ids -----------------------------------------------------------------------------


def test_ollama_ids_are_prefixed_and_tagged():
    assert tag_of("qwen3-coder-30b") == "qwen3-coder-30b:latest"
    assert tag_of("ollama/gemma4:e2b") == "gemma4:e2b"
    assert tag_of("hf.co/ggml-org/gemma-4-E2B-it-GGUF:Q4_0") == "hf.co/ggml-org/gemma-4-E2B-it-GGUF:Q4_0"
    assert tag_of("hf.co/x/y") == "hf.co/x/y:latest"
    assert daimon_id("gemma4:e2b") == "ollama/gemma4:e2b"


# -- OllamaBackend -------------------------------------------------------------------


def test_ollama_sends_the_bare_tag_with_thinking_off_and_labels_with_the_prefix():
    sent = {}

    def post(url, headers, payload):
        sent.update(payload, url=url)
        return {"model": "gemma4:e2b", "choices": [{"message": {"content": "hola"}}], "usage": {}}

    backend = OllamaBackend("gemma4:e2b", client=FakeOllama(), post_fn=post)
    result = backend.generate(_msgs())
    assert sent["url"] == "http://ollama.test/v1/chat/completions"
    assert sent["model"] == "gemma4:e2b"
    assert sent["reasoning_effort"] == "none"  # chat_template_kwargs lo ignora Ollama
    assert "chat_template_kwargs" not in sent and "id_slot" not in sent
    assert result.model_id == "ollama/gemma4:e2b"
    assert result.requested_model_id is None


def test_a_model_without_thinking_gets_no_reasoning_field():
    sent = {}
    backend = OllamaBackend(
        "phi4-mini:3.8b",
        client=FakeOllama(),
        post_fn=lambda u, h, p: sent.update(p) or {"choices": [{"message": {"content": "x"}}]},
    )
    backend.generate(_msgs())
    assert "reasoning_effort" not in sent


def test_thinking_can_be_turned_back_on(monkeypatch):
    monkeypatch.setenv("DAIMON_OLLAMA_THINK", "1")
    sent = {}
    backend = OllamaBackend(
        "gemma4:e2b",
        client=FakeOllama(),
        post_fn=lambda u, h, p: sent.update(p) or {"choices": [{"message": {"content": "x"}}]},
    )
    backend.generate(_msgs())
    assert "reasoning_effort" not in sent


def test_vision_comes_from_api_show_not_from_v1_models():
    assert OllamaBackend("gemma4:e2b", client=FakeOllama()).supports_vision is True
    assert OllamaBackend("phi4-mini:3.8b", client=FakeOllama()).supports_vision is False


def test_reasoning_that_ate_the_budget_is_retried():
    calls = []

    def post(url, headers, payload):
        calls.append(payload["max_tokens"])
        if len(calls) == 1:
            # Lo que contesta Ollama: sin reasoning_tokens en usage, el razonamiento aparte.
            return {
                "choices": [{"finish_reason": "length", "message": {"content": "", "reasoning": "Okay, the user..."}}],
                "usage": {"completion_tokens": 8},
            }
        return {"choices": [{"finish_reason": "stop", "message": {"content": "rama"}}], "usage": {}}

    backend = OllamaBackend("gemma4:e2b", client=FakeOllama(), post_fn=post)
    result = backend.generate(_msgs(), max_tokens=8)
    assert result.content == "rama"
    assert calls[1] > calls[0]


def test_a_missing_tag_says_how_to_pull_it():
    def post(url, headers, payload):
        raise CloudBackendError("cloud request failed: Client error '404 Not Found'")

    backend = OllamaBackend("gemma4:e2b", client=FakeOllama(), post_fn=post)
    with pytest.raises(CloudBackendError, match="ollama pull gemma4:e2b"):
        backend.generate(_msgs())


def test_context_comes_from_api_ps_and_loads_the_model_when_asked():
    client = FakeOllama()
    backend = OllamaBackend("gemma4:e2b", client=client)
    assert backend.context_tokens() is None
    assert backend.context_tokens(load=True) == 32768
    assert ("warm", "gemma4:e2b") in client.calls


def test_served_status_says_installed_and_loaded():
    backend = OllamaBackend("gemma4:e2b", client=FakeOllama(loaded=["gemma4:e2b"]))
    assert backend.served_status() == {
        "ready": True,
        "served": "ollama/gemma4:e2b",
        "loaded": True,
        "size": 1000,
        "size_vram": 600,
    }


def test_passthrough_payload_gets_bare_tag_and_thinking_off():
    backend = OllamaBackend("phi4-mini:3.8b", client=FakeOllama())
    payload = backend.adapt_raw_payload(
        {"model": "ollama/phi4-mini:3.8b", "messages": [], "chat_template_kwargs": {"enable_thinking": False}}
    )
    assert payload["model"] == "phi4-mini:3.8b"
    assert payload["reasoning_effort"] == "none"


# -- LocalSwitchBackend --------------------------------------------------------------


def test_default_is_llama_server_exactly_as_before():
    switch = _switch()
    assert switch.name == "llama-server"
    assert switch.model_id == "qwen3-vl-30b"
    assert switch.status_line() == "general (qwen3-vl-30b @ llama-server)"
    assert switch.generate(_msgs()).content == "llama"


def test_catalog_lists_llama_and_chat_capable_ollama_models():
    models = {m["id"]: m for m in _switch(loaded=()).local_models()}
    assert set(models) == {"qwen3-vl-30b", "ollama/gemma4:e2b", "ollama/phi4-mini:3.8b"}
    assert models["qwen3-vl-30b"]["active"] is True
    assert models["ollama/gemma4:e2b"]["vision"] is True
    assert models["ollama/phi4-mini:3.8b"]["vision"] is False


def test_allowlist_limits_the_ollama_models(monkeypatch):
    monkeypatch.setenv("DAIMON_OLLAMA_MODELS", "phi4-mini:3.8b")
    ids = [m["id"] for m in _switch().local_models()]
    assert ids == ["qwen3-vl-30b", "ollama/phi4-mini:3.8b"]


def test_with_the_core_ollama_cannot_be_chosen_and_mellum_stays(monkeypatch):
    # Con el núcleo, el `llm` es Mellum: elegir Ollama lo apagaba y el control esperaba en vano el
    # puerto del núcleo, con un mensaje falso (/optimus, 12/11/2026).
    monkeypatch.setenv("DAIMON_LOCAL_NUCLEO", "1")
    control = FakeControl(running=True)
    sw = _switch(control=control, loaded=())
    with pytest.raises(ValueError, match="núcleo local"):
        sw.select("ollama/gemma4:e2b", wait=True)
    assert control.calls == [] and sw.provider == "llama-server" and sw.switch.state == "idle"


def test_switch_to_ollama_stops_llama_first_and_never_both():
    control = FakeControl(running=True)
    switch = _switch(control=control, loaded=())
    switch.select("ollama/gemma4:e2b", wait=True)
    assert control.calls == ["stop"]
    assert switch.ollama.calls == [("warm", "gemma4:e2b")]
    assert switch.provider == "ollama" and switch.model_id == "ollama/gemma4:e2b"
    assert switch.switch.state == "idle"
    assert not control.running()


def test_switch_between_ollama_models_unloads_the_previous_one():
    switch = _switch("ollama", "gemma4:e2b", loaded=["gemma4:e2b"])
    switch.select("ollama/phi4-mini:3.8b", wait=True)
    assert switch.ollama.calls[0] == ("unload", "gemma4:e2b")
    assert switch.ollama.loaded == ["phi4-mini:3.8b"]


def test_switch_back_to_llama_unloads_every_ollama_model_then_starts_it():
    control = FakeControl(running=False)
    switch = _switch("ollama", "gemma4:e2b", loaded=["gemma4:e2b", "phi4-mini:3.8b"], control=control)
    state = switch.select("qwen3-vl-30b", wait=True)
    assert switch.ollama.loaded == []
    assert control.calls == ["start"]
    assert switch.provider == "llama-server"
    assert state["unloaded"] == ["gemma4:e2b", "phi4-mini:3.8b"]


def test_a_foreign_llama_server_blocks_the_switch_and_kills_nothing():
    control = FakeControl(running=True, foreign=True)
    switch = _switch(control=control)
    state = switch.select("ollama/gemma4:e2b", wait=True)
    assert state["state"] == "failed" and "no arrancó Daimon" in state["reason"]
    assert switch.ollama.calls == []  # Ollama no carga nada mientras :8000 siga vivo


def test_a_tag_that_is_not_installed_is_rejected_before_anything_stops():
    control = FakeControl(running=True)
    switch = _switch(control=control)
    with pytest.raises(ValueError, match="ollama pull qwen3:4b"):
        switch.select("ollama/qwen3:4b")
    assert control.calls == []


def test_requests_during_a_switch_are_refused_not_queued():
    switch = _switch()
    switch.switch.state = "switching"
    switch.switch.to_id = "ollama/gemma4:e2b"
    with pytest.raises(LocalSwitchError):
        switch.generate(_msgs())


def test_a_request_for_another_local_model_is_answered_by_the_active_one_and_marked():
    switch = _switch()
    result = switch.generate_for_model(_msgs(), "ollama/gemma4:e2b")
    assert result.content == "llama"
    assert result.requested_model_id == "ollama/gemma4:e2b"
    assert switch.ollama.calls == []  # nunca carga un segundo modelo


def test_selection_round_trips(tmp_path):
    path = tmp_path / "local-selection.env"
    write_selection("ollama", "gemma4:e2b", path)
    assert read_selection(path) == {"DAIMON_LLM_PROVIDER": "ollama", "DAIMON_OLLAMA_MODEL": "gemma4:e2b"}


def test_factory_starts_on_ollama_and_registers_the_resolver(monkeypatch, tmp_path):
    monkeypatch.delenv("DAIMON_SPORE_PATH", raising=False)
    monkeypatch.setenv("DAIMON_LOCAL_SELECTION_FILE", str(tmp_path / "none.env"))
    monkeypatch.setenv("DAIMON_LLM_BASE_URL", "http://llama.test/v1")
    monkeypatch.setenv("DAIMON_LLM_PROVIDER", "ollama")
    monkeypatch.setenv("DAIMON_OLLAMA_MODEL", "gemma4:e2b")
    monkeypatch.setattr("daimon_host.backends.local_switch.OllamaClient", FakeOllama)
    backend, status = factory.build_local_backend()
    try:
        assert status == "general (ollama/gemma4:e2b @ ollama)"
        endpoint = local_model.local_endpoint()
        assert endpoint.model == "gemma4:e2b" and endpoint.model_id == "ollama/gemma4:e2b"
        assert endpoint.chat_url == "http://ollama.test/v1/chat/completions"
        assert endpoint.payload(messages=[])["reasoning_effort"] == "none"
        assert local_model.active_provider() == "ollama"
    finally:
        local_model.register(None)


def test_factory_with_ollama_but_no_tag_degrades_to_the_stub(monkeypatch, tmp_path):
    monkeypatch.delenv("DAIMON_SPORE_PATH", raising=False)
    monkeypatch.setenv("DAIMON_LOCAL_SELECTION_FILE", str(tmp_path / "none.env"))
    monkeypatch.setenv("DAIMON_LLM_PROVIDER", "ollama")
    monkeypatch.delenv("DAIMON_OLLAMA_MODEL", raising=False)
    backend, status = factory.build_local_backend()
    assert backend.name == "stub" and "DAIMON_OLLAMA_MODEL" in status


def test_resolver_falls_back_to_env_without_a_registered_backend(monkeypatch):
    local_model.register(None)
    monkeypatch.setenv("DAIMON_LLM_BASE_URL", "http://llama.test/v1")
    monkeypatch.setenv("DAIMON_LLM_MODEL", "gemma4-e4b")
    endpoint = local_model.local_endpoint()
    assert (endpoint.base_url, endpoint.model, endpoint.extra_body) == ("http://llama.test/v1", "gemma4-e4b", None)


# -- routes --------------------------------------------------------------------------


def test_passthrough_to_ollama_strips_the_prefix_and_turns_thinking_off():
    seen = {}

    def handler(request: httpx.Request) -> httpx.Response:
        import json

        seen.update(json.loads(request.content), url=str(request.url))
        return httpx.Response(200, json={"model": "gemma4:e2b", "choices": [{"message": {"content": "ok"}}]})

    state = SimpleNamespace(local=_switch("ollama", "gemma4:e2b"), cloud_backend=None)
    assert resolve_target(state, "ollama/phi4-mini:3.8b")[0] is state.local
    app = FastAPI()
    app.include_router(
        build_models_router(state, client_factory=lambda: httpx.Client(transport=httpx.MockTransport(handler)))
    )
    response = TestClient(app).post(
        "/v1/models/chat/completions", json={"model": "local", "messages": [{"role": "user", "content": "x"}]}
    )
    assert response.status_code == 200
    assert seen["url"] == "http://ollama.test/v1/chat/completions"
    assert seen["model"] == "gemma4:e2b"
    assert seen["reasoning_effort"] == "none"


def test_passthrough_during_a_switch_is_503():
    state = SimpleNamespace(local=_switch(), cloud_backend=None)
    state.local.switch.state = "switching"
    app = FastAPI()
    app.include_router(build_models_router(state))
    response = TestClient(app).post(
        "/v1/models/chat/completions", json={"model": "local", "messages": [{"role": "user", "content": "x"}]}
    )
    assert response.status_code == 503


def test_local_models_routes_list_and_select():
    state = SimpleNamespace(local=_switch())
    client = TestClient(_router_app(state))
    listing = client.get("/v1/local-models").json()
    assert listing["active"] == "qwen3-vl-30b" and listing["provider"] == "llama-server"
    assert {m["provider"] for m in listing["models"]} == {"llama-server", "ollama"}
    assert client.post("/v1/local-models/select", json={"id": "ollama/nope:1b"}).status_code == 400


def _router_app(state):
    app = FastAPI()
    app.include_router(build_local_models_router(state))
    return app


def test_passthrough_answers_the_llama_alias_with_the_active_model_after_a_switch():
    # MonkeyGrab arranca pidiendo el alias de llama-server; tras cambiar a Ollama no
    # puede volver el 404 "unknown model" del 30/10.
    state = SimpleNamespace(local=_switch("ollama", "gemma4:e2b"), cloud_backend=None)
    assert resolve_target(state, "qwen3-vl-30b")[0] is state.local


def test_the_local_team_keeps_its_status_line_and_follows_the_switch():
    from daimon_host.backends.cloud import OpenAICompatBackend
    from daimon_host.backends.local_team import LocalTeamBackend

    switch = _switch()
    team = LocalTeamBackend(switch, OpenAICompatBackend("http://helper.test/v1", "daimon-helper"))
    assert team.status_line() == "Daimon (qwen3-vl-30b + Qwen helper)"
    switch.select("ollama/gemma4:e2b", wait=True)
    assert team.model_id == "ollama/gemma4:e2b" and team.name == "ollama"
    assert team.status_line() == "Daimon (ollama/gemma4:e2b + Qwen helper)"
