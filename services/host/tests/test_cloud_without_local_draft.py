"""En Nube la respuesta sale de la nube: el modelo local no genera un borrador que se tira."""

from __future__ import annotations

from fastapi.testclient import TestClient

from daimon_host.backends import BackendResult, ChatMessage
from daimon_host.backends.cloud import OpenAICompatBackend
from daimon_host.server import create_app


class CountingLocal:
    """Un local que cuenta cuántas veces genera (en la GPU real, cada vez son segundos o minutos)."""

    name = "counting-local"
    model_id = "local-lento"

    def __init__(self) -> None:
        self.calls = 0

    def generate(self, messages: list[ChatMessage], **_kwargs) -> BackendResult:
        self.calls += 1
        return BackendResult(content="borrador local", model_id=self.model_id, confidence=0.9)


def _cloud(fail: bool = False) -> OpenAICompatBackend:
    def post(url, headers, payload):
        if fail:
            raise RuntimeError("el proveedor respondió 503 Service Unavailable")
        return {"model": payload["model"], "choices": [{"message": {"content": "París"}}], "usage": {}}

    return OpenAICompatBackend("https://api.deepseek.test/v1", "deepseek-v4-pro", provider_id="deepseek", post_fn=post)


def _ask(local: CountingLocal, cloud: OpenAICompatBackend, routing_mode: str = "cloud") -> dict:
    client = TestClient(create_app(local_backend=local, cloud_backend=cloud))
    response = client.post(
        "/v1/chat/completions",
        json={
            "model": "deepseek-v4-pro",
            "routing_mode": routing_mode,
            "messages": [{"role": "user", "content": "¿Capital de Francia?"}],
        },
    )
    assert response.status_code == 200
    return response.json()


def test_cloud_mode_does_not_generate_a_local_draft(isolated_user_config):
    local = CountingLocal()

    body = _ask(local, _cloud())

    assert body["choices"][0]["message"]["content"] == "París"
    assert local.calls == 0


def test_if_the_cloud_fails_the_local_model_still_answers(isolated_user_config):
    local = CountingLocal()

    body = _ask(local, _cloud(fail=True))

    assert body["choices"][0]["message"]["content"] == "borrador local"
    assert body["daimon"]["cloud_error"]
    assert body["daimon"]["local_confidence"] == 0.9
    assert local.calls == 1


def test_local_mode_still_uses_the_local_model(isolated_user_config):
    local = CountingLocal()

    body = _ask(local, _cloud(), routing_mode="local")

    assert body["choices"][0]["message"]["content"] == "borrador local"
    assert local.calls == 1
