"""Un modelo gratis de otra conexión contesta el chat sin cambiar el proveedor activo."""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from daimon_host.backends import BackendResult, ChatMessage
from daimon_host.routes import chat_turn
from daimon_host.server import create_app

FREE = "tencent/hy3:free"
IMAGE = {"type": "image_url", "image_url": {"url": "data:image/png;base64,AAAA"}}


class Local:
    name = "local"
    model_id = "daimon-o"

    def generate(self, _messages: list[ChatMessage], **_kwargs) -> BackendResult:
        return BackendResult(content="contestó el local", model_id=self.model_id, confidence=0.9)


class ChatCloud:
    """La nube del chat: un proveedor que no ofrece el modelo gratis."""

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

    class FreeCloud:
        name = "free-cloud"

        def __init__(self, base_url, model, **kwargs):
            self.base_url, self.model_id, self.provider_id = base_url, model, kwargs.get("provider_id")
            self.seen: list[list[ChatMessage]] = []
            built.append({"base_url": base_url, "model": model, **kwargs, "backend": self})

        def generate(self, messages, **_kwargs):
            self.seen.append(messages)
            return BackendResult(content="contestó el gratis", model_id=self.model_id)

    monkeypatch.setattr(chat_turn, "OpenAICompatBackend", FreeCloud)
    cloud = ChatCloud()
    client = TestClient(create_app(local_backend=Local(), cloud_backend=cloud))
    return client, cloud, built


def _connect_free(client, *, api_key: str | None = "clave-secreta-123456") -> str:
    """Una conexión de OpenRouter que NO es la activa, con un modelo gratis descubierto."""
    body = {"provider": "openrouter", "default_model": "openrouter/free"}
    if api_key:
        body["api_key"] = api_key
    created = client.post("/v1/provider-connections", json=body)
    assert created.status_code == 201, created.text
    connection_id = created.json()["id"]
    client.app.state.provider_connections.update_catalog(
        connection_id, [FREE, "openrouter/free", "openai/gpt-6"], free=[FREE, "openrouter/free"]
    )
    return connection_id


def _ask(client, model: str, content="hola") -> dict:
    response = client.post(
        "/v1/chat/completions",
        json={"routing_mode": "cloud", "cloud_model": model, "messages": [{"role": "user", "content": content}]},
    )
    assert response.status_code == 200, response.text
    return response.json()


def test_a_free_model_of_another_connection_answers_the_chat(host):
    client, cloud, built = host
    _connect_free(client)

    answer = _ask(client, FREE)

    assert answer["choices"][0]["message"]["content"] == "contestó el gratis"
    assert answer["model"] == FREE
    assert answer["daimon"]["cloud_model"] == FREE
    assert cloud.calls == 0
    assert built[-1]["model"] == FREE
    assert built[-1]["provider_id"] == "openrouter"
    assert built[-1]["api_key"] == "clave-secreta-123456"
    # Sin otro gratis concreto no hay relevo: el enrutador de gratis no cuenta, pisaría la elección.
    assert not built[-1]["extra_body"]


def test_a_paid_model_of_another_connection_does_not_leave_the_chat_cloud(host):
    client, cloud, built = host
    _connect_free(client)

    answer = _ask(client, "openai/gpt-6")

    assert answer["choices"][0]["message"]["content"] == "contestó la nube del chat"
    assert cloud.calls == 1
    assert built == []


def test_without_credential_the_free_connection_is_not_used(host):
    client, _cloud, built = host
    _connect_free(client, api_key=None)

    answer = _ask(client, FREE)

    assert answer["choices"][0]["message"]["content"] == "contestó la nube del chat"
    assert built == []


def test_a_local_turn_never_reaches_the_free_model(host):
    client, _cloud, built = host
    _connect_free(client)

    response = client.post(
        "/v1/chat/completions",
        json={"routing_mode": "local", "cloud_model": FREE, "messages": [{"role": "user", "content": "hola"}]},
    ).json()

    assert response["choices"][0]["message"]["content"] == "contestó el local"
    assert all(not item["backend"].seen for item in built)


def test_images_never_travel_to_the_free_model(host):
    client, _cloud, built = host
    _connect_free(client)
    client.post(
        "/v1/chat/completions",
        json={
            "routing_mode": "cloud",
            "cloud_model": FREE,
            "messages": [
                {"role": "user", "content": [{"type": "text", "text": "mirá"}, IMAGE]},
                {"role": "assistant", "content": "la vi"},
                {"role": "user", "content": "¿y ahora?"},
            ],
        },
    )

    sent = [message for item in built for messages in item["backend"].seen for message in messages]
    assert sent, "el turno de texto tenía que llegar al gratis"
    assert not any(
        isinstance(message.content, list) and any(part.get("type") == "image_url" for part in message.content)
        for message in sent
    )


def test_the_phone_chat_catalog_offers_the_free_models_of_other_connections(host):
    client, _cloud, _built = host
    _connect_free(client)

    catalog = client.get("/v1/chats/models").json()

    free = [option for option in catalog["cloud"] if option.get("free")]
    assert [(o["ref"], o["model"], o["provider"]) for o in free] == [
        (f"cloud:{FREE}", FREE, "openrouter"),
        ("cloud:openrouter/free", "openrouter/free", "openrouter"),
    ]
    assert "openai/gpt-6" not in [o["model"] for o in catalog["cloud"]]


def test_cloud_models_lists_the_free_models_of_other_connections(host):
    client, _cloud, _built = host
    connection_id = _connect_free(client)

    listed = client.get("/v1/cloud/models").json()

    assert listed["free_elsewhere"] == [
        {"id": FREE, "provider": "openrouter", "connection_id": connection_id},
        {"id": "openrouter/free", "provider": "openrouter", "connection_id": connection_id},
    ]


def test_a_connection_without_credential_offers_nothing(host):
    client, _cloud, _built = host
    _connect_free(client, api_key=None)

    assert "free_elsewhere" not in client.get("/v1/cloud/models").json()
    assert not [o for o in client.get("/v1/chats/models").json()["cloud"] if o.get("free")]
