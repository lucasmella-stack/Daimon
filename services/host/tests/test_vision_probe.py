"""Elegir un modelo de nube para ver lo prueba antes: tiene que VER, no sólo aceptar la imagen.

El 6/10/2026 `deepseek-v4-pro` recibió una imagen con una palabra escrita, no dio
ningún error y contestó "Ninguna". Un proveedor que acepta el pedido no por eso ve.
"""

from __future__ import annotations

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from daimon_host import senses, vision_probe
from daimon_host.backends import BackendResult, ChatMessage
from daimon_host.provider_connections import ProviderConnectionStore
from daimon_host.routes.senses_routes import build_senses_router


class FakeVision:
    """Un modelo de nube de mentira: contesta lo que se le diga, y anota lo que recibió."""

    answer = "Magenta."
    error: Exception | None = None
    built: list[dict] = []
    seen: list[list[ChatMessage]] = []

    def __init__(self, base_url, model, **kwargs):
        self.model_id = model
        type(self).built.append({"base_url": base_url, "model": model, **kwargs})

    def generate(self, messages, **kwargs):
        type(self).seen.append(messages)
        if type(self).error is not None:
            raise type(self).error
        return BackendResult(content=type(self).answer, model_id=self.model_id)


@pytest.fixture()
def setup(tmp_path, monkeypatch):
    monkeypatch.setenv("DAIMON_SENSES_CONFIG", str(tmp_path / "senses.json"))
    FakeVision.answer, FakeVision.error, FakeVision.built, FakeVision.seen = "Magenta.", None, [], []
    store = ProviderConnectionStore(config_path=tmp_path / "host.json")
    connection = store.create(
        provider="deepseek", label="DeepSeek", base_url=None, default_model=None, api_key="sk-secreta-123"
    )
    app = FastAPI()
    app.include_router(
        build_senses_router(
            senses.WhisperManager(running=lambda: None, running_file=lambda: None), store, vision_backend=FakeVision
        )
    )
    return TestClient(app), connection["id"]


def _choose(client, connection, model="deepseek-flash"):
    return client.put("/v1/senses/vision", json={"target": connection, "model": model})


def test_a_model_that_sees_the_probe_image_is_accepted(setup):
    client, connection = setup

    response = _choose(client, connection)

    assert response.status_code == 200
    assert client.get("/v1/senses/vision").json()["model"] == "deepseek-flash"
    # Se le mandó una imagen de verdad, con la credencial de esa conexión y ese modelo.
    assert FakeVision.built[0]["model"] == "deepseek-flash" and FakeVision.built[0]["api_key"] == "sk-secreta-123"
    parts = FakeVision.seen[0][-1].content
    assert any(
        part.get("type") == "image_url" and part["image_url"]["url"].startswith("data:image/png;base64,")
        for part in parts
    )


@pytest.mark.parametrize("answer", ["Ninguna", "No puedo ver imágenes.", "", "Azul"])
def test_a_model_that_answers_without_seeing_cannot_be_chosen(setup, answer):
    client, connection = setup
    FakeVision.answer = answer

    response = _choose(client, connection, "deepseek-v4-pro")

    assert response.status_code == 422
    assert response.json()["detail"] == "deepseek-v4-pro no ve imágenes: no reconoció la imagen de prueba."
    # Y la vista sigue donde estaba.
    assert client.get("/v1/senses/vision").json()["target"] == "local"


def test_a_provider_that_rejects_the_image_says_so_without_leaking(setup):
    client, connection = setup
    FakeVision.error = RuntimeError("400 sk-secreta-123 image_url not supported")

    response = _choose(client, connection)

    assert response.status_code == 422
    assert response.json()["detail"] == "deepseek no aceptó la imagen de prueba con deepseek-flash."
    assert "sk-secreta" not in response.text


def test_a_working_vision_is_not_replaced_by_one_that_fails(setup):
    client, connection = setup
    assert _choose(client, connection, "deepseek-flash").status_code == 200
    FakeVision.answer = "Ninguna"

    assert _choose(client, connection, "deepseek-v4-pro").status_code == 422
    assert client.get("/v1/senses/vision").json()["model"] == "deepseek-flash"


def test_going_back_to_local_never_asks_anyone(setup):
    client, _connection = setup

    assert client.put("/v1/senses/vision", json={"target": "local"}).status_code == 200
    assert FakeVision.seen == []


@pytest.mark.parametrize("answer", ["magenta", "Es fucsia.", "ROSA", "Pink", "Violeta", "púrpura"])
def test_the_probe_accepts_the_ways_a_model_names_that_color(answer):
    assert vision_probe.saw_the_color(answer) is True


def test_the_probe_image_is_a_real_png():
    import base64

    raw = base64.b64decode(vision_probe.PROBE_IMAGE_B64)
    assert raw.startswith(b"\x89PNG\r\n\x1a\n") and len(raw) < 2000


def test_a_connection_without_credential_is_rejected_before_probing(setup, monkeypatch):
    client, connection = setup
    monkeypatch.setattr(ProviderConnectionStore, "api_key", lambda self, connection_id: None)

    response = _choose(client, connection)

    assert response.status_code == 422 and FakeVision.seen == [] and FakeVision.built == []
