"""El bloque «Conectado» del Cerebro del teléfono."""

from __future__ import annotations

import asyncio
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer

import pytest

from daimon_host.phone import connected
from daimon_host.phone.connected import cloud_line, local_line


class _Switching:
    def __init__(self, state: str) -> None:
        self._state = state

    def public(self) -> dict:
        return {"state": self._state}


class _Local:
    def __init__(self, models: list[dict], switch: str = "idle") -> None:
        self._models = models
        self.switch = _Switching(switch)

    def local_models(self) -> list[dict]:
        return self._models


def test_el_local_es_el_activo_listo_si_esta_cargado() -> None:
    local = _Local(
        [
            {"id": "a", "label": "Otro", "active": False, "loaded": True, "provider": "llama"},
            {"id": "b", "label": "Daimon-O", "active": True, "loaded": True, "provider": "llama"},
        ]
    )
    assert local_line(local) == {"status": "up", "model": "Daimon-O"}


def test_el_local_cambiando_o_sin_cargar_esta_caido_y_ollama_cuenta_como_listo() -> None:
    llama = [{"id": "b", "label": "Daimon-O", "active": True, "loaded": False, "provider": "llama"}]
    assert local_line(_Local(llama))["status"] == "down"
    cargado = [{**llama[0], "loaded": True}]
    assert local_line(_Local(cargado, switch="switching"))["status"] == "down"
    ollama = [{"id": "q", "label": "qwen", "active": True, "loaded": False, "provider": "ollama"}]
    assert local_line(_Local(ollama))["status"] == "up"


def test_sin_selector_es_lo_que_sirve_llama_server() -> None:
    class Plain:
        def served_status(self) -> dict:
            return {"ready": True, "served": "gemma"}

    assert local_line(Plain()) == {"status": "up", "model": "gemma"}
    assert local_line(object()) == {"status": "down", "model": None}


def test_el_equipo_local_es_primario_auxiliar_y_listo_y_sin_equipo_es_none() -> None:
    class Team:
        def team_status(self) -> dict:
            return {"ready": False, "primary": "daimon-charla", "helper": "qwen", "mode": "x", "speculation": True}

    assert connected.team_line(Team()) == {"ready": False, "primary": "daimon-charla", "helper": "qwen"}
    assert connected.team_line(object()) is None


def test_la_nube_no_saca_la_url_ni_si_hay_clave() -> None:
    line = cloud_line(
        {
            "configured": True,
            "backend": "openai",
            "provider": None,
            "model": "m",
            "base_url": "https://x",
            "key_configured": True,
        }
    )
    assert line == {"configured": True, "provider": "openai", "model": "m"}


class _Services(BaseHTTPRequestHandler):
    def do_GET(self) -> None:  # noqa: N802 - nombre de http.server
        self.send_response(200 if self.path == "/v1/health" else 404)
        self.end_headers()

    def do_POST(self) -> None:  # noqa: N802 - nombre de http.server
        self.rfile.read(int(self.headers.get("content-length") or 0))
        # Whisper vivo contesta 400 a un pedido vacío.
        self.send_response(400 if self.path == "/inference" else 404)
        self.end_headers()

    def log_message(self, *args: object) -> None:
        return


@pytest.fixture
def services_url():
    server = HTTPServer(("127.0.0.1", 0), _Services)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{server.server_address[1]}"
    server.shutdown()


def test_voz_y_whisper_vivos_se_ven_arriba(services_url: str, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(connected, "VOICE_URL", services_url)
    monkeypatch.setattr(connected, "WHISPER_URL", services_url)
    assert asyncio.run(connected.services_up()) == (True, True)


def test_voz_y_whisper_que_no_contestan_se_ven_caidos(monkeypatch: pytest.MonkeyPatch) -> None:
    # Un puerto donde no escucha nadie.
    monkeypatch.setattr(connected, "VOICE_URL", "http://127.0.0.1:9")
    monkeypatch.setattr(connected, "WHISPER_URL", "http://127.0.0.1:9")
    assert asyncio.run(connected.services_up(timeout_s=0.5)) == (False, False)
