"""Contrato HTTP de las etiquetas.

Las rutas viven bajo `/v1/provider-connections`, que ya tiene `DELETE /{id}`:
el test de sombra prueba que `DELETE /tags/{tag}` suelta una etiqueta y no
intenta borrar una conexión llamada "tags".
"""

from __future__ import annotations

from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from daimon_host.config import HostConfig
from daimon_host.model_tags import MODEL_TAGS
from daimon_host.routes.provider_connections_routes import build_provider_connections_router

BASE = "/v1/provider-connections"


@pytest.fixture
def client(tmp_path: Path) -> TestClient:
    app = FastAPI()
    app.include_router(
        build_provider_connections_router(config_path=tmp_path / "host.json", legacy_config=HostConfig())
    )
    return TestClient(app)


def _connection(client: TestClient, label: str = "OR") -> dict:
    response = client.post(BASE, json={"provider": "openrouter", "label": label, "api_key": "or-secret"})
    assert response.status_code == 201
    return response.json()


def test_the_list_enumerates_every_tag_and_a_fresh_host_has_them_all_on_local(client: TestClient):
    payload = client.get(f"{BASE}/tags").json()

    assert list(payload["tags"]) == list(MODEL_TAGS)
    assert payload["tags"] == dict.fromkeys(MODEL_TAGS, {"target": "local", "model": None, "model_ref": "local"})


def test_the_list_enumerates_every_tag_even_when_unassigned(client: TestClient):
    for tag in MODEL_TAGS:
        assert client.delete(f"{BASE}/tags/{tag}").status_code == 200

    payload = client.get(f"{BASE}/tags").json()

    assert payload["tags"] == dict.fromkeys(MODEL_TAGS)


def test_put_assigns_a_tag_to_a_connection_with_a_concrete_model(client: TestClient):
    created = _connection(client)

    response = client.put(f"{BASE}/tags/arquitecto", json={"target": created["id"], "model": "anthropic/claude-opus-5"})

    assert response.status_code == 200
    assert response.json()["tags"]["arquitecto"] == {
        "target": created["id"],
        "model": "anthropic/claude-opus-5",
        "model_ref": f"connection:{created['id']}/anthropic/claude-opus-5",
    }
    listed = client.get(BASE).json()["connections"][0]
    assert listed["tags"] == {"arquitecto": "anthropic/claude-opus-5"}
    assert "or-secret" not in response.text


def test_put_without_a_model_uses_the_connections_default_model(client: TestClient):
    created = _connection(client)

    payload = client.put(f"{BASE}/tags/peon", json={"target": created["id"]}).json()

    assert payload["tags"]["peon"]["model"] == "meta-llama/llama-3.3-70b-instruct"


def test_put_local_moves_the_tag_to_the_local_model(client: TestClient):
    created = _connection(client)
    client.put(f"{BASE}/tags/peon", json={"target": created["id"]})

    payload = client.put(f"{BASE}/tags/peon", json={"target": "local"}).json()

    assert payload["tags"]["peon"] == {"target": "local", "model": None, "model_ref": "local"}
    assert client.get(BASE).json()["connections"][0]["tags"] == {}


def test_delete_clears_a_tag_and_is_not_shadowed_by_delete_connection(client: TestClient):
    response = client.delete(f"{BASE}/tags/peon")

    assert response.status_code == 200
    assert response.json()["tags"]["peon"] is None
    assert client.get(f"{BASE}/tags").json()["tags"]["peon"] is None


@pytest.mark.parametrize("method", ["PUT", "DELETE"])
def test_an_unknown_tag_is_404_on_every_verb(client: TestClient, method: str):
    response = client.request(method, f"{BASE}/tags/jefe", json={"target": "local"})

    assert response.status_code == 404
    assert response.json()["detail"] == "etiqueta desconocida"


def test_an_unknown_connection_is_404(client: TestClient):
    response = client.put(f"{BASE}/tags/peon", json={"target": "pc_noexiste"})

    assert response.status_code == 404
    assert response.json()["detail"] == "provider connection not found"


def test_an_empty_model_is_400(client: TestClient):
    created = _connection(client)
    client.delete(f"{BASE}/tags/peon")

    response = client.put(f"{BASE}/tags/peon", json={"target": created["id"], "model": "   "})

    assert response.status_code == 400
    # El rechazo no mueve la etiqueta: sigue sin destino.
    assert client.get(f"{BASE}/tags").json()["tags"]["peon"] is None


def test_pointing_a_tag_at_local_with_a_model_is_400_instead_of_ignoring_it(client: TestClient):
    """El local no sirve otro modelo. Aceptar el body y descartar el `model`
    prometería una etiqueta que apunta a algo que no existe — mismo criterio
    que el modelo vacío en una conexión."""
    created = _connection(client)
    client.put(f"{BASE}/tags/peon", json={"target": created["id"]})

    response = client.put(f"{BASE}/tags/peon", json={"target": "local", "model": "anthropic/claude-opus-5"})

    assert response.status_code == 400
    assert "local" in response.json()["detail"]
    # Y no movió nada: la etiqueta sigue donde estaba.
    assert client.get(f"{BASE}/tags").json()["tags"]["peon"]["target"] == created["id"]


def test_deleting_the_connection_leaves_its_tags_without_target(client: TestClient):
    created = _connection(client)
    client.put(f"{BASE}/tags/peon", json={"target": created["id"]})

    assert client.delete(f"{BASE}/{created['id']}").status_code == 204

    assert client.get(f"{BASE}/tags").json()["tags"]["peon"] is None


def test_the_list_carries_the_mode_of_every_slot(client: TestClient):
    assert client.get(f"{BASE}/tags").json()["modes"] == {"arquitecto": "default", "peon": "default"}


def test_put_mode_switches_between_default_and_manual(client: TestClient):
    connection = _connection(client)
    client.post(f"{BASE}/{connection['id']}/activate")

    manual = client.put(f"{BASE}/tags/arquitecto/mode", json={"mode": "manual"})
    assert manual.status_code == 200
    assert manual.json()["modes"]["arquitecto"] == "manual"
    assert manual.json()["tags"]["arquitecto"]["target"] == connection["id"]

    assert client.put(f"{BASE}/tags/arquitecto", json={"target": "local"}).json()["modes"]["arquitecto"] == "manual"
    back = client.put(f"{BASE}/tags/arquitecto/mode", json={"mode": "default"}).json()
    assert back["modes"]["arquitecto"] == "default"
    assert back["tags"]["arquitecto"]["target"] == connection["id"]


def test_put_mode_rejects_what_it_does_not_know(client: TestClient):
    assert client.put(f"{BASE}/tags/arquitecto/mode", json={"mode": "automatico"}).status_code == 422
    assert client.put(f"{BASE}/tags/sensei/mode", json={"mode": "default"}).status_code == 404
