"""`POST /v1/spores/active` con llama-server en producción: un 409 que explica qué hacer.

Hasta el 5/11 activaba el estado KV del módulo en el slot (el camino «nativo»). Los estados se
sacaron: el chat elige el módulo solo y lo pega como texto, y el interruptor del panel es
`PUT /v1/kernel/modules/{id}`. Lo que queda acá es el sidecar HF de ParasitCortex.
"""

from __future__ import annotations

from fastapi import FastAPI
from fastapi.testclient import TestClient

from daimon_host.routes import spores_routes


class _Llama:
    """Backend de producción: NO es SporeBackend."""

    name = "llama-server"
    model_id = "gemma4-e4b"

    def generate(self, messages, **kw):  # pragma: no cover
        raise AssertionError("no debería generar")


def _client() -> TestClient:
    app = FastAPI()
    st = type("S", (), {"local": _Llama(), "backend_status": "x"})()
    app.include_router(spores_routes.build_spores_router(st))
    return TestClient(app)


def test_without_parasitcortex_it_explains_where_the_switch_is(monkeypatch):
    monkeypatch.delenv("DAIMON_PARASITCORTEX_ROOT", raising=False)
    monkeypatch.setenv("DAIMON_NATIVE_STATES_DIR", "/slots")  # la variable vieja ya no abre otro camino
    r = _client().post("/v1/spores/active", json={"spore_paths": ["git"]})
    assert r.status_code == 409
    detail = r.json()["detail"]
    assert "DAIMON_PARASITCORTEX_ROOT" in detail and "PUT /v1/kernel/modules/{id}" in detail
