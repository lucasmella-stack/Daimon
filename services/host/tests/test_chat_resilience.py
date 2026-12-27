"""Chat resilience: a flaky local backend must degrade, never 500."""

from __future__ import annotations

import json

import pytest
from fastapi.testclient import TestClient

from daimon_host.backends import BackendResult, ChatMessage
from daimon_host.server import create_app


def test_fetch_tool_knowledge_is_best_effort_when_host_rs_down(monkeypatch):
    """A routing failure must never break the chat: returns (None, None)."""
    from daimon_host.server import _fetch_tool_knowledge

    # Point at a closed port so the request fails fast.
    monkeypatch.setenv("DAIMON_HOST_RS_URL", "http://127.0.0.1:59231")
    assert _fetch_tool_knowledge("como creo un venv con uv") == (None, None)


class _FlakyOnceBackend:
    """Raises on the first call, then succeeds — simulates a transient local
    backend hiccup (e.g. a GPU-constrained llama-server 400ing under load)."""

    name = "flaky-once"
    model_id = "flaky-once"

    def __init__(self) -> None:
        self.calls = 0

    def generate(self, messages: list[ChatMessage], **_kwargs) -> BackendResult:
        self.calls += 1
        if self.calls == 1:
            raise RuntimeError("simulated transient 400 from llama-server")
        return BackendResult(content="segundo intento, ok", model_id=self.name)


class _AlwaysFailingBackend:
    """Simulates a local backend that fails on every attempt."""

    name = "always-failing"
    model_id = "always-failing"

    def __init__(self) -> None:
        self.calls = 0

    def generate(self, messages: list[ChatMessage], **_kwargs) -> BackendResult:
        self.calls += 1
        raise RuntimeError("simulated persistent local backend failure")


def test_chat_retries_once_after_a_transient_local_failure(client_factory=None):
    """A single local-backend exception must not 500 the whole turn — the retry
    (which succeeds) should surface as a normal local reply."""
    backend = _FlakyOnceBackend()
    app = create_app(local_backend=backend, cloud_backend=None)
    resp = (
        TestClient(app)
        .post(
            "/v1/chat/completions",
            json={"messages": [{"role": "user", "content": "hola"}]},
        )
        .json()
    )

    assert backend.calls == 2
    assert resp["choices"][0]["message"]["content"] == "segundo intento, ok"
    assert resp["choices"][0]["finish_reason"] == "stop"


def test_chat_degrades_to_admit_unsure_when_local_fails_twice():
    """Two consecutive local failures must degrade through the existing
    unsure/local_only path (an honest admission) instead of a raw 500."""
    backend = _AlwaysFailingBackend()
    app = create_app(local_backend=backend, cloud_backend=None)
    client = TestClient(app)
    client.put("/v1/policy", json={"mode": "local_only"})
    resp = client.post(
        "/v1/chat/completions",
        json={"messages": [{"role": "user", "content": "hola"}]},
    ).json()

    assert backend.calls == 2
    assert resp["choices"][0]["finish_reason"] == "admit_unsure"
    assert resp["daimon"]["action"] == "admit_unsure"


# ─── auth: X-Daimon-Key middleware ─────────────────────────────────────────


class _TimingOutBackend:
    """Simula un llama-server que no contesta a tiempo (CPU saturada)."""

    name = "timing-out"
    model_id = "timing-out"
    timeout = 1.0

    def __init__(self) -> None:
        self.calls = 0

    def generate(self, messages: list[ChatMessage], **_kwargs) -> BackendResult:
        self.calls += 1
        raise TimeoutError("simulated read timeout")


def test_chat_does_not_retry_a_local_timeout():
    """Reintentar un timeout duplica la carga: llama-server sigue generando el
    pedido abandonado y el segundo compite con él. Medido: 120s + 120s para
    terminar en unsure. Un timeout es UN intento y degradación honesta."""
    backend = _TimingOutBackend()
    app = create_app(local_backend=backend, cloud_backend=None)
    client = TestClient(app)
    client.put("/v1/policy", json={"mode": "local_only"})
    resp = client.post(
        "/v1/chat/completions",
        json={"messages": [{"role": "user", "content": "hola"}]},
    ).json()

    assert backend.calls == 1
    assert resp["choices"][0]["finish_reason"] == "admit_unsure"


@pytest.mark.parametrize("stream", [False, True])
def test_with_no_model_running_it_says_so_instead_of_pretending_doubt(stream: bool):
    """Una instalación nueva sin modelo ni clave: «no lo sé con certeza» no le decía a nadie qué hacer."""
    from daimon_host.backends import OpenAICompatBackend

    app = create_app(
        local_backend=OpenAICompatBackend(base_url="http://127.0.0.1:59231/v1", model="prueba"), cloud_backend=None
    )
    client = TestClient(app)
    client.put("/v1/policy", json={"mode": "local_only"})
    reply = client.post(
        "/v1/chat/completions", json={"messages": [{"role": "user", "content": "hola"}], "stream": stream}
    )
    if stream:
        events = [line[6:] for line in reply.text.splitlines() if line.startswith("data: {")]
        said = "".join(json.loads(event)["choices"][0]["delta"].get("content", "") for event in events)
    else:
        said = reply.json()["choices"][0]["message"]["content"]
    assert said.startswith("No hay ningún modelo encendido") and "Cerebro → Modelos" in said
    assert "no inventarte" not in said
