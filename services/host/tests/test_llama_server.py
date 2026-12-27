"""Tests for the local general (llama-server) backend."""

from __future__ import annotations

import pytest

from daimon_host.backends import ChatMessage, LlamaServerBackend, build_general_backend
from daimon_host.backends.llama_server import DEFAULT_LLAMA_MODEL, chat_slot_body


def test_defaults_to_llama_server_endpoint():
    backend = LlamaServerBackend()
    assert backend.name == "llama-server"
    assert backend.base_url == "http://127.0.0.1:8000/v1"
    assert backend._url() == "http://127.0.0.1:8000/v1/chat/completions"


def test_generate_parses_llama_server_response():
    backend = LlamaServerBackend(post_fn=lambda *_: {"choices": [{"message": {"content": "def add(a,b): return a+b"}}]})
    result = backend.generate([ChatMessage(role="user", content="suma en python")])
    assert "def add" in result.content
    assert result.unsure is False


def test_factory_none_without_env(monkeypatch):
    monkeypatch.delenv("DAIMON_LLM_BASE_URL", raising=False)
    assert build_general_backend() is None


def test_factory_builds_from_env(monkeypatch):
    monkeypatch.setenv("DAIMON_LLM_BASE_URL", "http://127.0.0.1:8000/v1")
    monkeypatch.setenv("DAIMON_LLM_MODEL", "daimon-x")
    backend = build_general_backend()
    assert backend is not None
    assert backend.model == "daimon-x"


def test_default_model_is_the_alias_actually_served(monkeypatch):
    """Sin DAIMON_LLM_MODEL el host debe nombrar el modelo que llama-server sirve.

    Regresión: el default era `daimon-x`, un fine-tune que vive en HF y no está
    cargado, así que el host anunciaba un modelo inexistente cuando el env no
    lo corregía.
    """
    monkeypatch.setenv("DAIMON_LLM_BASE_URL", "http://127.0.0.1:8000/v1")
    monkeypatch.delenv("DAIMON_LLM_MODEL", raising=False)
    backend = build_general_backend()
    assert backend is not None
    assert backend.model == DEFAULT_LLAMA_MODEL
    assert DEFAULT_LLAMA_MODEL not in {"daimon-x", "daimon-r"}


def test_served_status_names_the_model_llama_server_has_loaded(monkeypatch):
    backend = LlamaServerBackend("http://127.0.0.1:8000/v1", "qwen3-vl-30b")
    monkeypatch.setattr(backend, "_fetch_models", lambda: [{"id": "gemma4-e4b"}])
    # El alias real, no el `model_id` configurado: llama.cpp sirve lo que tenga cargado.
    assert backend.served_status() == {"ready": True, "served": "gemma4-e4b"}


def _router(*models):
    """Lo que lista el enrutador de llama.cpp: cada preset con su estado."""
    return lambda: [{"id": name, "status": {"value": value}} for name, value in models]


def test_served_status_with_a_router_names_the_model_asked_for(monkeypatch):
    # El núcleo local (scripts/start-nucleo.sh) sirve la charla y la visión detrás de un enrutador.
    backend = LlamaServerBackend("http://127.0.0.1:8005/v1", "daimon-charla")
    monkeypatch.setattr(
        backend,
        "_fetch_models",
        _router(("daimon-ocr", "loaded"), ("daimon-charla", "loaded"), ("daimon-vista", "loaded")),
    )
    assert backend.served_status() == {"ready": True, "served": "daimon-charla"}


@pytest.mark.parametrize(
    "models",
    [(("daimon-ocr", "loaded"), ("daimon-vista", "loaded")), (("daimon-charla", "loading"), ("daimon-ocr", "loaded"))],
    ids=["no-instalado", "cargando"],
)
def test_a_router_without_the_asked_model_loaded_is_not_ready(monkeypatch, models):
    # Antes decía «listo» con otro modelo (/optimus, 12/11): una señal falsa.
    backend = LlamaServerBackend("http://127.0.0.1:8005/v1", "daimon-charla")
    monkeypatch.setattr(backend, "_fetch_models", _router(*models))
    assert backend.served_status() == {"ready": False, "served": None}


def test_served_status_is_not_ready_when_llama_server_is_down(monkeypatch):
    backend = LlamaServerBackend("http://127.0.0.1:8000/v1", "qwen3-vl-30b")

    def down():
        raise OSError("connection refused")

    monkeypatch.setattr(backend, "_fetch_models", down)
    assert backend.served_status() == {"ready": False, "served": None}


def test_timeout_is_generous_by_default_and_env_overridable(monkeypatch):
    """120s vencía en turnos normales de un MoE en CPU y disparaba reintentos."""
    monkeypatch.delenv("DAIMON_LLM_TIMEOUT_SECS", raising=False)
    assert LlamaServerBackend().timeout == 600.0
    monkeypatch.setenv("DAIMON_LLM_TIMEOUT_SECS", "45")
    assert LlamaServerBackend().timeout == 45.0
    monkeypatch.setenv("DAIMON_LLM_TIMEOUT_SECS", "no-es-numero")
    assert LlamaServerBackend().timeout == 600.0


def test_the_chat_is_pinned_only_when_asked(monkeypatch):
    """Con los estados KV en el slot 1 el chat iba fijo al 0. Sin estados (5/11), llama-server
    elige el slot por parecido de prompt, que reusa el prefijo del kernel; un pin explícito manda."""
    monkeypatch.delenv("DAIMON_LLM_SLOT", raising=False)
    monkeypatch.setenv("DAIMON_NATIVE_STATES_DIR", "/states")  # la variable vieja ya no fija nada
    monkeypatch.setenv("DAIMON_NATIVE_SLOT", "1")
    assert chat_slot_body() is None
    monkeypatch.setenv("DAIMON_LLM_SLOT", "3")
    assert chat_slot_body() == {"id_slot": 3}
    monkeypatch.setenv("DAIMON_LLM_SLOT", "x")
    assert chat_slot_body() is None


def test_pinned_slot_travels_in_the_payload(monkeypatch):
    monkeypatch.setenv("DAIMON_LLM_SLOT", "0")
    seen = {}

    def post(_url, _headers, payload):
        seen.update(payload)
        return {"choices": [{"message": {"content": "ok"}, "finish_reason": "stop"}], "usage": {}}

    LlamaServerBackend(post_fn=post).generate([ChatMessage(role="user", content="hola")])
    assert seen.get("id_slot") == 0
