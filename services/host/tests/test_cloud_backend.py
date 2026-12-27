"""Tests for the OpenAI-compatible cloud fallback backend (no network)."""

from __future__ import annotations

import pytest

from daimon_host.backends import (
    ChatMessage,
    CloudBackendError,
    OpenAICompatBackend,
    build_cloud_backend,
)


def _msgs(text: str) -> list[ChatMessage]:
    return [ChatMessage(role="user", content=text)]


def test_parses_openai_response_and_sends_auth():
    """Happy path: content extracted; key sent as Bearer, model in payload."""
    captured: dict = {}

    def fake_post(url: str, headers: dict, payload: dict) -> dict:
        captured["url"] = url
        captured["headers"] = headers
        captured["payload"] = payload
        return {
            "choices": [{"message": {"role": "assistant", "content": "respuesta cloud"}}],
            "usage": {"prompt_tokens": 5, "completion_tokens": 3},
        }

    backend = OpenAICompatBackend("https://gw.example/v1", "claude-sonnet", api_key="sk-test", post_fn=fake_post)
    result = backend.generate(_msgs("pregunta dura"))

    assert result.content == "respuesta cloud"
    assert result.completion_tokens == 3
    assert captured["url"] == "https://gw.example/v1/chat/completions"
    assert captured["headers"]["Authorization"] == "Bearer sk-test"
    assert captured["payload"]["model"] == "claude-sonnet"


def test_reports_the_model_that_actually_answered():
    """Un llama-server tiene UN modelo cargado y no valida el "model" del pedido:
    si le pedís daimon-r pero solo tiene daimon-x, contesta igual — con daimon-x.
    Antes esto se etiquetaba en silencio con el modelo PEDIDO (daimon-r), así que
    el usuario nunca podía saber que en realidad le contestó otro modelo.
    """

    def fake_post(_url, _headers, payload):
        assert payload["model"] == "daimon-r"  # esto es lo que se pidió
        return {
            "model": "daimon-x",  # esto es lo que el server tenía cargado de verdad
            "choices": [{"message": {"content": "hola"}}],
        }

    backend = OpenAICompatBackend("http://127.0.0.1:8000/v1", "daimon-x", post_fn=fake_post)
    result = backend.generate_for_model(_msgs("hola"), model="daimon-r")

    assert result.model_id == "daimon-x", "debe quedar el modelo que REALMENTE contestó"
    assert result.requested_model_id == "daimon-r", "y el pedido, para poder avisar del mismatch"


def test_no_mismatch_when_the_served_model_matches():
    """Caso feliz: no hay nada que avisar cuando coincide lo pedido con lo servido."""

    def fake_post(_url, _headers, _payload):
        return {"model": "daimon-x", "choices": [{"message": {"content": "hola"}}]}

    backend = OpenAICompatBackend("http://127.0.0.1:8000/v1", "daimon-x", post_fn=fake_post)
    result = backend.generate_for_model(_msgs("hola"), model="daimon-x")

    assert result.model_id == "daimon-x"
    assert result.requested_model_id is None


def test_no_auth_header_without_key():
    """Keyless local gateways: no Authorization header is sent."""

    def fake_post(_url, headers, _payload):
        assert "Authorization" not in headers
        return {"choices": [{"message": {"content": "ok"}}]}

    backend = OpenAICompatBackend("http://localhost:4000/v1", "local-gw", post_fn=fake_post)
    assert backend.generate(_msgs("hola")).content == "ok"


def test_supports_mimo_max_completion_tokens_param():
    captured: dict = {}

    def fake_post(_url: str, _headers: dict, payload: dict) -> dict:
        captured["payload"] = payload
        return {"choices": [{"message": {"content": "ok"}}]}

    backend = OpenAICompatBackend(
        "https://api.xiaomimimo.com/v1",
        "mimo-v2.5-pro",
        max_tokens_param="max_completion_tokens",
        post_fn=fake_post,
    )
    assert backend.generate(_msgs("hola")).content == "ok"
    assert captured["payload"]["model"] == "mimo-v2.5-pro"
    assert captured["payload"]["max_completion_tokens"] == 1024
    assert "max_tokens" not in captured["payload"]


def test_generate_for_model_overrides_payload_model_for_one_call():
    captured: dict = {}

    def fake_post(_url: str, _headers: dict, payload: dict) -> dict:
        captured["payload"] = payload
        return {"choices": [{"message": {"content": "ok"}}]}

    backend = OpenAICompatBackend("https://gw.example/v1", "default-model", post_fn=fake_post)
    result = backend.generate_for_model(_msgs("hola"), "mimo-v2.5-pro")

    assert result.model_id == "mimo-v2.5-pro"
    assert captured["payload"]["model"] == "mimo-v2.5-pro"
    assert backend.model == "default-model"


def test_malformed_response_raises_cloud_error():
    """Edge: a response missing choices → CloudBackendError, not a KeyError leak."""
    backend = OpenAICompatBackend("https://gw/v1", "m", post_fn=lambda *_: {"unexpected": True})
    with pytest.raises(CloudBackendError):
        backend.generate(_msgs("x"))


def test_factory_none_without_env(monkeypatch):
    monkeypatch.delenv("DAIMON_CLOUD_BASE_URL", raising=False)
    monkeypatch.delenv("DAIMON_CLOUD_MODEL", raising=False)
    assert build_cloud_backend() is None


def test_factory_builds_from_env(monkeypatch):
    monkeypatch.setenv("DAIMON_CLOUD_BASE_URL", "https://openrouter.ai/api/v1")
    monkeypatch.setenv("DAIMON_CLOUD_MODEL", "anthropic/claude-sonnet")
    monkeypatch.setenv("DAIMON_CLOUD_API_KEY", "sk-xyz")
    monkeypatch.setenv("DAIMON_CLOUD_PROVIDER", "openrouter")
    monkeypatch.setenv("DAIMON_CLOUD_MAX_TOKENS_PARAM", "max_completion_tokens")
    backend = build_cloud_backend()
    assert backend is not None
    assert backend.model == "anthropic/claude-sonnet"
    assert backend.max_tokens_param == "max_completion_tokens"
    assert backend.provider_id == "openrouter"
