"""16/12: de los 776 modelos de AI/ML, en el selector sólo los que la persona tildó.

Sin ninguno tildado aparece sólo el que está en uso (Lucas aprobó la regla el 16/12).
"""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from daimon_host.provider_connections import ProviderConnectionStore
from daimon_host.routes import cloud_routes
from daimon_host.server import create_app

CATALOG = ["a/uno", "b/dos", "c/tres", "d/cuatro"]


def test_el_store_guarda_los_tildados_y_los_publica(tmp_path) -> None:
    store = ProviderConnectionStore(config_path=tmp_path / "host.json")
    created = store.create(
        provider="aimlapi",
        label="AI/ML",
        base_url="https://api.aimlapi.com/v1",
        default_model="c/tres",
        api_key="k" * 20,
    )
    connection_id = created["id"]
    assert next(c for c in store.list() if c["id"] == connection_id)["chosen_models"] == []

    store.set_chosen(connection_id, ["b/dos", "a/uno", "b/dos", " "])

    reread = ProviderConnectionStore(config_path=tmp_path / "host.json")
    assert next(c for c in reread.list() if c["id"] == connection_id)["chosen_models"] == ["b/dos", "a/uno"]


@pytest.fixture()
def host(isolated_user_config, tmp_path, monkeypatch):
    monkeypatch.setenv("DAIMON_SENSES_CONFIG", str(tmp_path / "senses.json"))
    monkeypatch.setattr(
        cloud_routes,
        "provider_models",
        lambda _backend, refresh=False: {
            "provider": "aimlapi",
            "models": list(CATALOG),
            "source": "provider",
            "names": {},
        },
    )
    client = TestClient(create_app())
    created = client.post(
        "/v1/provider-connections",
        json={
            "provider": "aimlapi",
            "base_url": "https://api.aimlapi.com/v1",
            "api_key": "clave-secreta-123456",
            "default_model": "c/tres",
        },
    )
    assert created.status_code == 201, created.text
    connection_id = created.json()["id"]
    assert client.post(f"/v1/provider-connections/{connection_id}/activate").status_code == 200
    return client, connection_id


def test_sin_tildados_el_selector_muestra_solo_el_que_esta_en_uso(host) -> None:
    client, _ = host
    body = client.get("/v1/cloud/models").json()
    assert body["models"] == ["c/tres"]
    # El shell no avisa «modelo nuevo» por una lista que la persona eligió (16/12).
    assert body["chosen"] is True


def test_con_tildados_muestra_esos_mas_el_que_esta_en_uso(host) -> None:
    client, connection_id = host
    saved = client.put(
        f"/v1/provider-connections/{connection_id}/chosen-models", json={"models": ["a/uno", "d/cuatro"]}
    )
    assert saved.status_code == 200, saved.text
    assert saved.json()["chosen_models"] == ["a/uno", "d/cuatro"]
    assert client.get("/v1/cloud/models").json()["models"] == ["a/uno", "c/tres", "d/cuatro"]


def test_tildados_de_una_conexion_que_no_existe_da_404(host) -> None:
    client, _ = host
    assert client.put("/v1/provider-connections/nada/chosen-models", json={"models": []}).status_code == 404


def test_el_selector_del_telefono_respeta_los_tildados(host, monkeypatch) -> None:
    from daimon_host.chats import models as chat_models

    monkeypatch.setattr(
        chat_models,
        "provider_models",
        lambda _backend: {"provider": "aimlapi", "models": list(CATALOG), "source": "provider", "names": {}},
    )
    client, connection_id = host
    client.put(f"/v1/provider-connections/{connection_id}/chosen-models", json={"models": ["d/cuatro"]})
    assert [o["model"] for o in client.get("/v1/chats/models").json()["cloud"]] == ["c/tres", "d/cuatro"]
