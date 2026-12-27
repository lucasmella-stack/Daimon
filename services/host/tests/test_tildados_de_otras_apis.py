"""16/12: lo que se tilda en una API que no es la activa aparece en el selector y contesta.

Probado en la app: «agregá muse ember de aimlapi al selector» lo guardaba, pero el selector sólo
mostraba la nube activa (DeepSeek). Como los gratis de otras conexiones, un modelo tildado se
ofrece siempre y el turno va a su conexión sin cambiar la nube del chat.
"""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from daimon_host.backends import BackendResult, ChatMessage
from daimon_host.routes import chat_turn
from daimon_host.server import create_app

TILDADO = "meta/muse-ember"


class Local:
    name = "local"
    model_id = "daimon-o"

    def generate(self, _messages: list[ChatMessage], **_kwargs) -> BackendResult:
        return BackendResult(content="contestó el local", model_id=self.model_id, confidence=0.9)


class ChatCloud:
    name = "chat-cloud"
    model_id = "deepseek-flash"
    provider_id = None

    def __init__(self) -> None:
        self.calls = 0

    def generate(self, _messages: list[ChatMessage], **_kwargs) -> BackendResult:
        self.calls += 1
        return BackendResult(content="contestó la nube del chat", model_id=self.model_id)


@pytest.fixture()
def host(isolated_user_config, tmp_path, monkeypatch):
    monkeypatch.setenv("DAIMON_SENSES_CONFIG", str(tmp_path / "senses.json"))
    built: list[dict] = []

    class OtherApi:
        name = "otra-api"

        def __init__(self, base_url, model, **kwargs):
            self.base_url, self.model_id, self.provider_id = base_url, model, kwargs.get("provider_id")
            built.append({"base_url": base_url, "model": model, **kwargs})

        def generate(self, _messages, **_kwargs):
            return BackendResult(content="contestó el tildado", model_id=self.model_id)

    monkeypatch.setattr(chat_turn, "OpenAICompatBackend", OtherApi)
    cloud = ChatCloud()
    client = TestClient(create_app(local_backend=Local(), cloud_backend=cloud))
    created = client.post(
        "/v1/provider-connections",
        json={
            "provider": "aimlapi",
            "label": "aimlapi",
            "base_url": "https://api.aimlapi.com/v1",
            "api_key": "clave-secreta-123456",
            "default_model": "openai/gpt-6.3-astra",
        },
    )
    assert created.status_code == 201, created.text
    connection_id = created.json()["id"]
    store = client.app.state.provider_connections
    store.update_catalog(connection_id, [TILDADO, "x-ai/grok-4-5", "openai/gpt-6.3-astra"])
    return client, cloud, built, connection_id


def _ask(client, model: str) -> dict:
    response = client.post(
        "/v1/chat/completions",
        json={"routing_mode": "cloud", "cloud_model": model, "messages": [{"role": "user", "content": "hola"}]},
    )
    assert response.status_code == 200, response.text
    return response.json()


def test_el_selector_ofrece_los_tildados_de_otra_api(host) -> None:
    client, _cloud, _built, connection_id = host
    client.put(f"/v1/provider-connections/{connection_id}/chosen-models", json={"models": [TILDADO]})

    listed = client.get("/v1/cloud/models").json()

    assert listed["chosen_elsewhere"] == [
        {"id": TILDADO, "provider": "aimlapi", "label": "aimlapi", "connection_id": connection_id}
    ]


def test_sin_tildados_otra_api_no_ofrece_nada(host) -> None:
    client, *_ = host
    assert "chosen_elsewhere" not in client.get("/v1/cloud/models").json()


def test_un_tildado_de_otra_api_contesta_sin_cambiar_la_nube_del_chat(host) -> None:
    client, cloud, built, connection_id = host
    client.put(f"/v1/provider-connections/{connection_id}/chosen-models", json={"models": [TILDADO]})

    answer = _ask(client, TILDADO)

    assert answer["choices"][0]["message"]["content"] == "contestó el tildado"
    assert cloud.calls == 0
    assert built[-1]["model"] == TILDADO
    assert built[-1]["base_url"] == "https://api.aimlapi.com/v1"
    assert built[-1]["api_key"] == "clave-secreta-123456"


def test_uno_sin_tildar_de_otra_api_sigue_en_la_nube_del_chat(host) -> None:
    client, cloud, built, _connection_id = host
    answer = _ask(client, "x-ai/grok-4-5")
    assert answer["choices"][0]["message"]["content"] == "contestó la nube del chat"
    assert cloud.calls == 1 and built == []


def test_el_telefono_tambien_ofrece_los_tildados_de_otra_api(host) -> None:
    client, _cloud, _built, connection_id = host
    client.put(f"/v1/provider-connections/{connection_id}/chosen-models", json={"models": [TILDADO]})

    catalog = client.get("/v1/chats/models").json()

    assert f"cloud:{TILDADO}" in [option["ref"] for option in catalog["cloud"]]
