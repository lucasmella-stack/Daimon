"""El selector Local dice quién programa: `GET /v1/local-models` trae `code_model`.

Experimento del 16/11/2026 (hallazgo #17): el selector decía «daimon-charla + Daimon» y el código lo
escribía Mellum; el nombre no decía qué modelo hacía qué.
"""

from __future__ import annotations

from types import SimpleNamespace

from fastapi import FastAPI
from fastapi.testclient import TestClient

from daimon_host.backends import code_engine
from daimon_host.routes.local_models_routes import build_local_models_router


def _get(monkeypatch, engine) -> dict:
    monkeypatch.setattr(code_engine, "_ENGINE", engine)
    app = FastAPI()
    app.include_router(build_local_models_router(SimpleNamespace(local=SimpleNamespace(model_id="daimon-charla"))))
    return TestClient(app).get("/v1/local-models").json()


def test_con_modelo_de_codigo_lo_nombra(monkeypatch):
    engine = SimpleNamespace(profile=SimpleNamespace(alias="mellum2.1"))
    assert _get(monkeypatch, engine)["code_model"] == "mellum2.1"


def test_sin_modelo_de_codigo_es_null(monkeypatch):
    assert _get(monkeypatch, None)["code_model"] is None
