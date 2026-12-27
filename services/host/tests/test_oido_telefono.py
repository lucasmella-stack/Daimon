"""El oído del teléfono: su propio motor (o el mismo de la PC) y qué hace si la PC no está.

«uno como fallback en el móvil y el otro para la PC», configurables desde los dos.
"""

from __future__ import annotations

import json
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from daimon_host import senses
from daimon_host.bots.voice import transcribe_for_bots
from daimon_host.routes import senses_routes
from daimon_host.routes.senses_routes import build_senses_router


@pytest.fixture(autouse=True)
def config(tmp_path, monkeypatch):
    path = tmp_path / "senses.json"
    monkeypatch.setenv("DAIMON_SENSES_CONFIG", str(path))
    return path


class Connections:
    def get(self, connection_id):
        return SimpleNamespace(id=connection_id, default_model="whisper-1") if connection_id == "groq" else None

    def api_key(self, connection_id):
        return "k" if connection_id == "groq" else None


def _client(monkeypatch) -> TestClient:
    monkeypatch.setattr(senses_routes.cloud_audio, "probe", lambda *a, **k: None)
    app = FastAPI()
    app.include_router(build_senses_router(SimpleNamespace(), connections=Connections()))
    return TestClient(app)


def test_sin_elegir_nada_el_teléfono_sigue_a_la_pc_y_no_dicta_sin_ella():
    assert senses.phone_stt_route() is None
    assert senses.phone_stt_fallback() == "none"


def test_el_teléfono_puede_tener_su_propio_motor_sin_tocar_el_de_la_pc(config, monkeypatch):
    client = _client(monkeypatch)

    answer = client.put("/v1/senses/stt/phone", json={"target": "groq", "model": "whisper-large-v3"})

    assert answer.status_code == 200
    assert answer.json()["follows_pc"] is False
    assert answer.json()["route"]["model"] == "whisper-large-v3"
    assert senses.sense_route("stt").is_cloud is False
    assert json.loads(config.read_text())["stt_phone"]["target"] == "groq"


def test_local_en_el_teléfono_es_el_whisper_de_la_pc_aunque_la_pc_use_la_nube(config, monkeypatch):
    config.write_text(json.dumps({"stt": {"target": "groq", "model": "whisper-1"}}))
    client = _client(monkeypatch)

    client.put("/v1/senses/stt/phone", json={"target": "local"})

    route = senses.phone_stt_route()
    assert route is not None and route.is_cloud is False


def test_volver_a_seguir_a_la_pc(monkeypatch):
    client = _client(monkeypatch)
    client.put("/v1/senses/stt/phone", json={"target": "groq", "model": "whisper-1"})

    answer = client.put("/v1/senses/stt/phone", json={"target": "pc"})

    assert answer.json()["follows_pc"] is True
    assert senses.phone_stt_route() is None


def test_el_respaldo_se_cambia_solo_y_no_toca_el_motor(monkeypatch):
    client = _client(monkeypatch)
    client.put("/v1/senses/stt/phone", json={"target": "groq", "model": "whisper-1"})

    answer = client.put("/v1/senses/stt/phone/fallback", json={"fallback": "android"})

    assert answer.json()["fallback"] == "android"
    assert senses.phone_stt_route() is not None
    assert client.put("/v1/senses/stt/phone/fallback", json={"fallback": "otro"}).status_code == 422


def test_una_conexión_desconocida_se_rechaza(monkeypatch):
    client = _client(monkeypatch)

    assert client.put("/v1/senses/stt/phone", json={"target": "inventada", "model": "x"}).status_code == 404
    assert client.put("/v1/senses/stt/phone", json={"target": "groq"}).status_code == 400
    assert senses.phone_stt_route() is None


def test_el_dictado_del_teléfono_usa_su_motor_y_no_el_de_la_pc(config):
    config.write_text(json.dumps({"stt": {"target": "local"}, "stt_phone": {"target": "groq", "model": "w3"}}))
    sent = {}

    text = transcribe_for_bots(
        b"m4a",
        "a.m4a",
        connections=Connections(),
        convert=lambda audio, name: b"wav",
        local=lambda wav: pytest.fail("el teléfono eligió la nube"),
        cloud=lambda connection, key, model, **k: sent.update(model=model) or "hola",
    )

    assert text == "hola" and sent == {"model": "w3"}


def test_siguiendo_a_la_pc_el_dictado_usa_el_motor_de_la_pc(config):
    config.write_text(json.dumps({"stt": {"target": "groq", "model": "pc-model"}}))
    sent = {}

    transcribe_for_bots(
        b"m4a",
        "a.m4a",
        connections=Connections(),
        convert=lambda audio, name: b"wav",
        local=lambda wav: pytest.fail("la PC eligió la nube"),
        cloud=lambda connection, key, model, **k: sent.update(model=model) or "hola",
    )

    assert sent == {"model": "pc-model"}


def test_un_respaldo_desconocido_en_el_archivo_no_manda_audio_a_google(config):
    config.write_text(json.dumps({"stt_phone_fallback": "google-a-escondidas"}))

    assert senses.phone_stt_fallback() == "none"
