"""El modo Sensei del chat se retiró el 27/9/2026: lo viejo no tiene que romper.

Un cliente viejo puede seguir mandando `sensei_mode`, y un host.json viejo puede
traer el bloque `sensei`. Ninguno de los dos puede tumbar un turno ni el
arranque; las rutas `/v1/sensei*` ya no existen.
"""

from __future__ import annotations

import json

import pytest
from fastapi.testclient import TestClient

from daimon_host import chat_pipeline
from daimon_host.backends import StubBackend
from daimon_host.config import load_config, save_config
from daimon_host.policy import EscalationMode
from daimon_host.server import create_app


@pytest.fixture(autouse=True)
def knowledge_asked(monkeypatch) -> list[str]:
    """Los turnos de acá no salen de la máquina del test.

    Un turno completo le pide a host-rs el saber de la herramienta y a misMEM
    los recuerdos. Sin esto, con host-rs levantado en la máquina el turno
    recibía saber de verdad y los tests pasaban de casualidad. Devuelve las
    preguntas que llegaron al doble, para probar que el doble está en el camino.
    """
    asked: list[str] = []

    def fake_knowledge(question: str) -> tuple[None, None]:
        asked.append(question)
        return None, None

    monkeypatch.setattr(chat_pipeline, "_fetch_tool_knowledge", fake_knowledge)
    monkeypatch.setattr(chat_pipeline._MISMEM, "recall_hits", lambda _query, **_kw: [])
    monkeypatch.setattr(chat_pipeline._MISMEM, "remember_async", lambda title, content: None)
    return asked


def test_old_client_sending_sensei_mode_still_gets_its_answer(client, knowledge_asked):
    resp = client.post(
        "/v1/chat/completions",
        json={
            "messages": [{"role": "user", "content": "hola, quién sos?"}],
            "sensei_mode": True,
        },
    )
    assert resp.status_code == 200
    daimon = resp.json()["daimon"]
    assert daimon["source"] == "local"
    assert "sensei_correction" not in daimon
    assert knowledge_asked == ["hola, quién sos?"]


@pytest.mark.parametrize(
    ("method", "path"),
    [
        ("get", "/v1/sensei"),
        ("put", "/v1/sensei"),
        ("get", "/v1/sensei/presets"),
        ("post", "/v1/sensei/test"),
        ("post", "/v1/sensei/correct"),
    ],
)
def test_sensei_routes_are_gone(client, method, path):
    kwargs = {} if method == "get" else {"json": {}}
    assert getattr(client, method)(path, **kwargs).status_code == 404


def test_legacy_host_json_with_a_sensei_block_loads_and_is_dropped_on_save(tmp_path):
    cfg = tmp_path / "host.json"
    cfg.write_text(
        json.dumps(
            {
                "policy": {"mode": "cloud_always"},
                "cloud": {"provider": "deepseek", "base_url": "https://x/v1", "model": "m"},
                "sensei": {
                    "provider": "deepseek",
                    "base_url": "https://x/v1",
                    "model": "m",
                    "api_key": "sk-legacy",
                    "min_confidence": 0.7,
                },
            }
        ),
        encoding="utf-8",
    )

    loaded = load_config(cfg)
    assert loaded.policy.mode is EscalationMode.CLOUD_ALWAYS
    assert loaded.cloud is not None and loaded.cloud.model == "m"

    save_config(loaded, cfg)
    assert "sensei" not in json.loads(cfg.read_text(encoding="utf-8"))

    # Y el host arranca igual con ese archivo.
    app = create_app(local_backend=StubBackend(), cloud_backend=None, config_path=cfg)
    assert TestClient(app).get("/v1/cloud").status_code == 200
