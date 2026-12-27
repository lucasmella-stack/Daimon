"""La vista de Modelos: una imagen la ve el local, o el modelo de nube que la persona eligió."""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from daimon_host import senses
from daimon_host.backends import BackendResult, ChatMessage
from daimon_host.routes import chat_turn, senses_routes
from daimon_host.server import create_app

IMAGE = {"type": "image_url", "image_url": {"url": "data:image/png;base64,AAAA"}}


class SeesTheProbe:
    """Un modelo de nube que pasa la prueba de la vista sin tocar la red."""

    def __init__(self, _base_url, model, **_kwargs):
        self.model_id = model

    def generate(self, _messages, **_kwargs) -> BackendResult:
        return BackendResult(content="magenta", model_id=self.model_id)


class SeeingLocal:
    name = "seeing-local"
    model_id = "qwen3-vl"
    supports_vision = True

    def __init__(self) -> None:
        self.calls = 0

    def generate(self, messages: list[ChatMessage], **_kwargs) -> BackendResult:
        self.calls += 1
        return BackendResult(content="lo vi en local", model_id=self.model_id, confidence=0.9)


@pytest.fixture()
def app(isolated_user_config, tmp_path, monkeypatch):
    monkeypatch.setenv("DAIMON_SENSES_CONFIG", str(tmp_path / "senses.json"))
    local = SeeingLocal()
    built: list[dict] = []

    class FakeCloud:
        name = "fake-vision"

        def __init__(self, base_url, model, **kwargs):
            self.base_url, self.model_id, self.provider_id = base_url, model, kwargs.get("provider_id")
            self.fail = False
            built.append({"base_url": base_url, "model": model, **kwargs, "backend": self})

        def generate(self, messages, **_kwargs):
            if self.fail:
                raise RuntimeError("este modelo no acepta imágenes")
            sees = any(isinstance(m.content, list) for m in messages)
            return BackendResult(content="lo vi en la nube" if sees else "sin imagen", model_id=self.model_id)

        def generate_for_model(self, messages, model, **_kwargs):
            # El backend real sabe cambiar de modelo por pedido: si el turno de la
            # vista lo usara, contestaría el modelo del chat y no el elegido para ver.
            return BackendResult(content="contestó otro modelo", model_id=model)

    monkeypatch.setattr(chat_turn, "OpenAICompatBackend", FakeCloud)
    # Elegir una vista de nube la prueba con una imagen (test_vision_probe.py): acá
    # todos los modelos "ven", para que estos tests hablen del ruteo y no de la prueba.
    monkeypatch.setattr(senses_routes, "OpenAICompatBackend", SeesTheProbe)
    client = TestClient(create_app(local_backend=local, cloud_backend=None))
    return client, local, built


def _connect(client) -> str:
    created = client.post(
        "/v1/provider-connections",
        json={"provider": "zhipu", "api_key": "clave-secreta-123456", "default_model": "glm-5.2"},
    )
    assert created.status_code == 201, created.text
    return created.json()["id"]


def _ask(client, content) -> dict:
    response = client.post(
        "/v1/chat/completions", json={"model": "x", "messages": [{"role": "user", "content": content}]}
    )
    assert response.status_code == 200, response.text
    return response.json()


def test_vision_is_local_until_the_person_chooses_otherwise(app):
    client, local, built = app
    _connect(client)

    assert client.get("/v1/senses/vision").json() == {"target": "local", "model": None, "available": True}
    body = _ask(client, [{"type": "text", "text": "¿qué ves?"}, IMAGE])

    # Hay una conexión de nube, pero nadie eligió ver con ella: la imagen no sale.
    assert body["choices"][0]["message"]["content"].startswith("lo vi en local")
    assert built == []


def test_with_cloud_vision_an_image_turn_goes_to_the_chosen_model(app):
    client, local, built = app
    connection = _connect(client)
    chosen = client.put("/v1/senses/vision", json={"target": connection, "model": "glm-4.6v"})
    assert chosen.json() == {"target": connection, "model": "glm-4.6v", "available": True}

    body = _ask(client, [{"type": "text", "text": "¿qué ves?"}, IMAGE])

    assert body["choices"][0]["message"]["content"] == "lo vi en la nube"
    assert local.calls == 0
    assert built[0]["model"] == "glm-4.6v"
    assert built[0]["api_key"] == "clave-secreta-123456"
    assert built[0]["base_url"] == "https://api.z.ai/api/paas/v4"
    # Lo propio del proveedor viaja con el modelo de la vista: sin `extra_body`, GLM
    # razona oculto ~27 s por respuesta.
    assert built[0]["provider_id"] == "zhipu"
    assert built[0]["extra_body"] == {"thinking": {"type": "disabled"}}


def test_a_turn_without_images_ignores_the_vision_choice(app):
    client, local, built = app
    client.put("/v1/senses/vision", json={"target": _connect(client), "model": "glm-4.6v"})

    body = _ask(client, "hola")

    assert body["choices"][0]["message"]["content"] == "lo vi en local"
    assert built == []


def test_if_the_cloud_model_cannot_see_the_local_one_answers(app):
    client, local, built = app
    client.put("/v1/senses/vision", json={"target": _connect(client), "model": "glm-5.2"})
    original = chat_turn.OpenAICompatBackend

    def failing(*args, **kwargs):
        backend = original(*args, **kwargs)
        backend.fail = True
        return backend

    chat_turn.OpenAICompatBackend = failing
    try:
        body = _ask(client, [{"type": "text", "text": "¿qué ves?"}, IMAGE])
    finally:
        chat_turn.OpenAICompatBackend = original

    assert body["choices"][0]["message"]["content"].startswith("lo vi en local")
    assert "no acepta imágenes" in body["daimon"]["cloud_error"]


def test_a_deleted_connection_never_sends_the_image_anywhere_else(app):
    client, local, built = app
    connection = _connect(client)
    client.put("/v1/senses/vision", json={"target": connection, "model": "glm-4.6v"})
    assert client.delete(f"/v1/provider-connections/{connection}").status_code == 204

    body = _ask(client, [{"type": "text", "text": "¿qué ves?"}, IMAGE])

    assert body["choices"][0]["message"]["content"].startswith("lo vi en local")
    assert built == []


def test_only_the_message_being_sent_decides_not_the_history(app):
    # Una captura de hace diez turnos no puede mandar a la nube un mensaje de ahora
    # que la persona escribió sin imagen (y quizá eligiendo Local para algo sensible).
    client, local, built = app
    client.put("/v1/senses/vision", json={"target": _connect(client), "model": "glm-4.6v"})

    response = client.post(
        "/v1/chat/completions",
        json={
            "model": "x",
            "routing_mode": "local",
            "messages": [
                {"role": "user", "content": [{"type": "text", "text": "¿qué ves?"}, IMAGE]},
                {"role": "assistant", "content": "un cuadrado"},
                {"role": "user", "content": "ahora algo privado, sin imagen"},
            ],
        },
    )

    assert response.status_code == 200
    assert response.json()["choices"][0]["message"]["content"].startswith("lo vi en local")
    assert built == []


def test_get_vision_says_when_the_chosen_connection_is_gone(app):
    client, _local, _built = app
    connection = _connect(client)
    client.put("/v1/senses/vision", json={"target": connection, "model": "glm-4.6v"})
    assert client.get("/v1/senses/vision").json() == {"target": connection, "model": "glm-4.6v", "available": True}

    client.delete(f"/v1/provider-connections/{connection}")

    # La elección sigue guardada, pero el panel no puede afirmar que las imágenes salen.
    assert client.get("/v1/senses/vision").json() == {"target": connection, "model": "glm-4.6v", "available": False}


def test_put_vision_validates_the_target(app):
    client, _local, _built = app
    connection = _connect(client)

    assert client.put("/v1/senses/vision", json={"target": "pc_inventada", "model": "x"}).status_code == 404
    assert client.put("/v1/senses/vision", json={"target": connection}).status_code == 400
    assert client.get("/v1/senses/vision").json()["target"] == "local"
    client.put("/v1/senses/vision", json={"target": connection, "model": "glm-4.6v"})
    assert client.put("/v1/senses/vision", json={"target": "local"}).json() == {
        "target": "local",
        "model": None,
        "available": True,
    }


def test_an_unreadable_file_means_local_never_cloud(tmp_path, monkeypatch):
    path = tmp_path / "senses.json"
    monkeypatch.setenv("DAIMON_SENSES_CONFIG", str(path))
    for broken in (
        "no es json",
        "[]",
        '{"vision": "nube"}',
        '{"vision": {"target": "pc_x"}}',
        '{"vision": {"target": "pc_x", "model": " "}}',
    ):
        path.write_text(broken, encoding="utf-8")
        assert senses.vision_route() == senses.VisionRoute()


def test_a_cloud_model_in_the_request_does_not_override_the_vision_model(app):
    # El selector de modelo del chat elige con quién se conversa; con qué se ve lo decide Stack.
    client, _local, built = app
    client.put("/v1/senses/vision", json={"target": _connect(client), "model": "glm-4.6v"})

    response = client.post(
        "/v1/chat/completions",
        json={
            "model": "x",
            "cloud_model": "glm-4.6",
            "messages": [{"role": "user", "content": [{"type": "text", "text": "?"}, IMAGE]}],
        },
    )

    assert response.json()["choices"][0]["message"]["content"] == "lo vi en la nube"
    assert response.json()["model"] == "glm-4.6v"
    assert built[0]["model"] == "glm-4.6v"


def test_a_connection_without_credential_cannot_see(app, monkeypatch):
    client, local, built = app
    connection = _connect(client)
    client.put("/v1/senses/vision", json={"target": connection, "model": "glm-4.6v"})
    from daimon_host.provider_connections import ProviderConnectionStore

    monkeypatch.setattr(ProviderConnectionStore, "api_key", lambda self, connection_id: None)

    body = _ask(client, [{"type": "text", "text": "¿qué ves?"}, IMAGE])

    assert body["choices"][0]["message"]["content"].startswith("lo vi en local")
    assert built == []
    assert client.get("/v1/senses/vision").json()["available"] is False


def test_without_a_connection_registry_cloud_vision_is_refused_and_ignored(tmp_path, monkeypatch):
    from types import SimpleNamespace

    from fastapi import FastAPI

    from daimon_host.backends import ChatMessage
    from daimon_host.routes.senses_routes import build_senses_router

    monkeypatch.setenv("DAIMON_SENSES_CONFIG", str(tmp_path / "senses.json"))
    app = FastAPI()
    app.include_router(build_senses_router())
    assert TestClient(app).put("/v1/senses/vision", json={"target": "pc_x", "model": "m"}).status_code == 404

    senses.save_vision_route(senses.VisionRoute(target="pc_x", model="m"))
    state = SimpleNamespace(provider_connections=None)
    assert chat_turn._vision_backend(state, [ChatMessage(role="user", content=[IMAGE])]) is None


def test_saving_the_vision_keeps_other_keys_and_local_never_carries_a_model(tmp_path, monkeypatch):
    import json

    path = tmp_path / "senses.json"
    monkeypatch.setenv("DAIMON_SENSES_CONFIG", str(path))
    path.write_text(
        json.dumps({"otra": {"clave": 1}, "vision": {"target": "local", "model": "colado"}}), encoding="utf-8"
    )

    assert senses.vision_route() == senses.VisionRoute()

    senses.save_vision_route(senses.VisionRoute(target="pc_x", model="m"))
    saved = json.loads(path.read_text(encoding="utf-8"))
    assert saved["otra"] == {"clave": 1}
    assert saved["vision"] == {"target": "pc_x", "model": "m"}


# El 6/10/2026, contra el host real del autor (chat en "siempre nube", vista en local): un
# mensaje con una imagen lo contestó deepseek-v4-pro. La imagen había salido de la máquina
# aunque Stack dice "las imágenes no salen de esta máquina", y encima ese modelo no la veía.
# Los tests de arriba arman el host sin nube de chat, así que no podían verlo.
class ChatCloud:
    """La nube del chat (no la de la vista): anota todo lo que recibe."""

    name = "chat-cloud"
    model_id = "deepseek-v4-pro"

    def __init__(self) -> None:
        self.seen: list[list[ChatMessage]] = []

    def generate(self, messages: list[ChatMessage], **_kwargs) -> BackendResult:
        self.seen.append(messages)
        return BackendResult(content="contestó la nube del chat", model_id=self.model_id)

    def images(self) -> int:
        return sum(
            1
            for messages in self.seen
            for message in messages
            if isinstance(message.content, list)
            for part in message.content
            if isinstance(part, dict) and part.get("type") == "image_url"
        )


@pytest.fixture()
def cloud_chat(isolated_user_config, tmp_path, monkeypatch):
    monkeypatch.setenv("DAIMON_SENSES_CONFIG", str(tmp_path / "senses.json"))
    local, cloud = SeeingLocal(), ChatCloud()
    return TestClient(create_app(local_backend=local, cloud_backend=cloud)), local, cloud


def _ask_in_cloud(client, messages) -> dict:
    response = client.post("/v1/chat/completions", json={"model": "x", "routing_mode": "cloud", "messages": messages})
    assert response.status_code == 200, response.text
    return response.json()


def test_with_local_vision_an_image_never_reaches_the_chat_cloud(cloud_chat):
    client, local, cloud = cloud_chat

    body = _ask_in_cloud(client, [{"role": "user", "content": [{"type": "text", "text": "¿qué ves?"}, IMAGE]}])

    assert body["choices"][0]["message"]["content"].startswith("lo vi en local")
    assert cloud.seen == []
    assert local.calls == 1


def test_a_later_text_turn_goes_to_the_cloud_without_the_old_image(cloud_chat):
    client, _local, cloud = cloud_chat

    body = _ask_in_cloud(
        client,
        [
            {"role": "user", "content": [{"type": "text", "text": "¿qué ves?"}, IMAGE]},
            {"role": "assistant", "content": "un cuadrado"},
            {"role": "user", "content": "gracias, ahora otra cosa"},
        ],
    )

    # El chat sigue en nube, como eligió la persona; lo que no viaja es la captura vieja.
    assert body["choices"][0]["message"]["content"] == "contestó la nube del chat"
    assert cloud.images() == 0
    # El texto que acompañaba a la imagen sí: la nube no pierde el hilo de la charla.
    history = " ".join(str(message.content) for message in cloud.seen[0])
    assert "¿qué ves?" in history and "un cuadrado" in history


def test_a_plain_cloud_chat_is_untouched(cloud_chat):
    client, local, cloud = cloud_chat

    body = _ask_in_cloud(client, [{"role": "user", "content": "hola"}])

    assert body["choices"][0]["message"]["content"] == "contestó la nube del chat"
    assert local.calls == 0


# Optimus (6/10): `_without_images` sólo conocía `image_url`. Otro cliente con la key puede
# mandar la imagen con otro nombre de parte y el mensaje viajaba intacto a la nube del chat.
@pytest.mark.parametrize(
    "part",
    [
        {"type": "input_image", "image_url": "data:image/png;base64,AAAA"},
        {"type": "image", "source": {"type": "base64", "data": "AAAA"}},
        {"type": "file", "file": {"file_data": "data:application/pdf;base64,AAAA"}},
        {"type": "input_audio", "input_audio": {"data": "AAAA", "format": "wav"}},
    ],
)
def test_only_text_ever_reaches_the_chat_cloud_whatever_the_part_is_called(cloud_chat, part):
    client, local, cloud = cloud_chat

    # Como mensaje nuevo: lo atiende el local, no la nube del chat.
    _ask_in_cloud(client, [{"role": "user", "content": [{"type": "text", "text": "mirá esto"}, part]}])
    assert cloud.seen == [] and local.calls == 1

    # Y si quedó en el historial, a la nube viaja sólo el texto.
    _ask_in_cloud(
        client,
        [
            {"role": "user", "content": [{"type": "text", "text": "mirá esto"}, part]},
            {"role": "assistant", "content": "visto"},
            {"role": "user", "content": "ahora otra cosa"},
        ],
    )
    assert len(cloud.seen) == 1
    assert all(isinstance(message.content, str) for message in cloud.seen[0])
    assert "AAAA" not in " ".join(str(message.content) for message in cloud.seen[0])
    assert "mirá esto" in " ".join(str(message.content) for message in cloud.seen[0])
