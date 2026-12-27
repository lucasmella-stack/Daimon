"""18/12: la cajita de una conexión propia (SubQ) no tenía dónde cargar otra clave.

El host ya sabía cambiarla (`set_api_key`, sin cambiar el id que usan los bots) pero no había ruta.
"""

from __future__ import annotations

from fastapi import FastAPI
from fastapi.testclient import TestClient

from daimon_host.config import HostConfig
from daimon_host.provider_connections import ProviderConnectionStore
from daimon_host.routes.provider_connections_routes import build_provider_connections_router


def _host(tmp_path):
    store = ProviderConnectionStore(config_path=tmp_path / "host.json")
    activated: list = []
    app = FastAPI()
    app.include_router(
        build_provider_connections_router(
            config_path=tmp_path / "host.json", legacy_config=HostConfig(), store=store, on_activate=activated.append
        )
    )
    client = TestClient(app)
    created = client.post(
        "/v1/provider-connections",
        json={
            "provider": "custom",
            "label": "SubQ",
            "base_url": "https://api.example.test/v1",
            "api_key": "vieja-123456",
            "default_model": "m",
        },
    )
    assert created.status_code == 201, created.text
    return client, store, created.json()["id"], activated


def test_cambia_la_clave_sin_cambiar_el_id_y_no_la_devuelve(tmp_path) -> None:
    client, store, connection_id, _ = _host(tmp_path)
    response = client.put(f"/v1/provider-connections/{connection_id}/api-key", json={"api_key": "  nueva-654321  "})
    assert response.status_code == 200, response.text
    assert response.json()["id"] == connection_id
    assert "nueva-654321" not in response.text
    assert store.api_key(connection_id) == "nueva-654321"
    assert ProviderConnectionStore(config_path=tmp_path / "host.json").api_key(connection_id) == "nueva-654321"


def test_si_esta_en_uso_la_nube_toma_la_clave_nueva(tmp_path) -> None:
    client, _, connection_id, activated = _host(tmp_path)
    assert client.post(f"/v1/provider-connections/{connection_id}/activate").status_code == 200
    client.put(f"/v1/provider-connections/{connection_id}/api-key", json={"api_key": "nueva-654321"})
    assert activated[-1].api_key == "nueva-654321"


def test_si_no_esta_en_uso_no_la_activa(tmp_path) -> None:
    client, _, connection_id, activated = _host(tmp_path)
    client.put(f"/v1/provider-connections/{connection_id}/api-key", json={"api_key": "nueva-654321"})
    assert activated == []


def test_clave_vacia_da_400_y_conexion_que_no_existe_da_404(tmp_path) -> None:
    client, store, connection_id, _ = _host(tmp_path)
    assert client.put(f"/v1/provider-connections/{connection_id}/api-key", json={"api_key": "   "}).status_code == 400
    assert store.api_key(connection_id) == "vieja-123456"
    assert client.put("/v1/provider-connections/no-existe/api-key", json={"api_key": "x" * 12}).status_code == 404
