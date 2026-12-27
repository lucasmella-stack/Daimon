"""Tests de la bitácora de velocidad real (`traje_velocidad`) y de su cable en la nube local.

Ninguno escribe en `.daimon-runtime` de verdad: o se pasa `ruta` con `tmp_path`, o se fija
`DAIMON_RUN_DIR` con monkeypatch.
"""

from __future__ import annotations

import json
import os

import pytest

from daimon_host import traje_velocidad
from daimon_host.backends import ChatMessage, OpenAICompatBackend


def _leer(ruta):
    return [json.loads(linea) for linea in ruta.read_text(encoding="utf-8").splitlines()]


def _timings(n: int, tps: float = 31.25) -> dict:
    return {"prompt_n": 100, "predicted_n": n, "predicted_per_second": tps}


def test_registra_linea(tmp_path):
    ruta = tmp_path / "velocidad.jsonl"

    traje_velocidad.registrar("daimon-charla", _timings(64), ruta=ruta)

    (linea,) = _leer(ruta)
    assert linea["model"] == "daimon-charla"
    assert linea["escribe_tps"] == pytest.approx(31.25)
    assert linea["n"] == 64
    assert isinstance(linea["t"], float)


def test_ignora_turnos_cortos(tmp_path):
    ruta = tmp_path / "velocidad.jsonl"

    traje_velocidad.registrar("daimon-charla", _timings(31), ruta=ruta)
    traje_velocidad.registrar("daimon-charla", None, ruta=ruta)  # la nube no manda timings

    assert not ruta.exists()


def test_disco_lleno_no_lanza(tmp_path, monkeypatch):
    ruta = tmp_path / "velocidad.jsonl"

    def abrir_lleno(*_args, **_kwargs):
        raise OSError(28, "No space left on device")

    monkeypatch.setattr(traje_velocidad.os, "open", abrir_lleno)

    # No debe lanzar: un error de disco no rompe el turno.
    traje_velocidad.registrar("daimon-charla", _timings(64), ruta=ruta)

    assert not ruta.exists()


def _escribir_viejas(ruta, cantidad: int = 1200) -> None:
    viejas = [
        json.dumps({"t": float(i), "model": "daimon-charla", "escribe_tps": 30.0, "n": 40}) for i in range(cantidad)
    ]
    ruta.write_text("\n".join(viejas) + "\n", encoding="utf-8")


def test_rota_a_ochocientas_lineas(tmp_path):
    ruta = tmp_path / "velocidad.jsonl"
    _escribir_viejas(ruta)  # ~86 KB: pasa el tope y se recorta

    traje_velocidad.registrar("mellum2.1", _timings(50, tps=12.5), ruta=ruta)

    lineas = _leer(ruta)
    assert len(lineas) == 800
    assert lineas[-1]["model"] == "mellum2.1"
    assert lineas[0]["t"] == 401.0  # 1201 líneas en total: se caen las 401 más viejas
    assert lineas[-2]["t"] == 1199.0  # la última vieja, justo antes de la nueva


def test_despues_de_recortar_no_reescribe_por_cien_turnos(tmp_path, monkeypatch):
    ruta = tmp_path / "velocidad.jsonl"
    _escribir_viejas(ruta)
    reescrituras = []
    original = traje_velocidad._reescribir_ultimas

    def contar(destino):
        reescrituras.append(destino)
        original(destino)

    monkeypatch.setattr(traje_velocidad, "_reescribir_ultimas", contar)

    traje_velocidad.registrar("daimon-charla", _timings(40), ruta=ruta)
    assert len(reescrituras) == 1  # el primero pasó el tope y recortó
    for _ in range(100):
        traje_velocidad.registrar("daimon-charla", _timings(40), ruta=ruta)

    assert len(reescrituras) == 1  # los cien siguientes sólo agregan
    assert len(_leer(ruta)) == 900  # 800 tras recortar + 100 agregados


def test_temporal_de_rotacion_es_unico_y_no_queda(tmp_path, monkeypatch):
    ruta = tmp_path / "velocidad.jsonl"
    destinos_usados: list[str] = []
    reemplazar_real = os.replace

    def registrar_reemplazo(origen, destino):
        destinos_usados.append(str(origen))
        reemplazar_real(origen, destino)

    monkeypatch.setattr(traje_velocidad.os, "replace", registrar_reemplazo)

    for _ in range(2):
        _escribir_viejas(ruta)
        traje_velocidad.registrar("daimon-charla", _timings(40), ruta=ruta)

    assert len(destinos_usados) == 2
    assert destinos_usados[0] != destinos_usados[1]  # no es un nombre fijo
    assert "velocidad.jsonl.tmp" not in destinos_usados
    assert [p.name for p in tmp_path.iterdir()] == ["velocidad.jsonl"]


@pytest.mark.parametrize("tps", [float("nan"), float("inf"), float("-inf")])
def test_ignora_velocidad_no_finita(tmp_path, tps):
    ruta = tmp_path / "velocidad.jsonl"

    traje_velocidad.registrar("daimon-charla", _timings(64, tps=tps), ruta=ruta)

    assert not ruta.exists()  # JSON estricto: nada de NaN ni Infinity en la bitácora


def test_respeta_daimon_run_dir(tmp_path, monkeypatch):
    monkeypatch.setenv("DAIMON_RUN_DIR", str(tmp_path))

    traje_velocidad.registrar("daimon-charla", _timings(40))

    assert (tmp_path / "velocidad.jsonl").exists()


def test_cloud_backend_registra_timings_locales(tmp_path, monkeypatch):
    monkeypatch.setenv("DAIMON_RUN_DIR", str(tmp_path))

    def fake_post(_url, _headers, _payload):
        return {
            "model": "daimon-charla",
            "choices": [{"message": {"content": "hola"}}],
            "timings": _timings(40, tps=44.0),
        }

    backend = OpenAICompatBackend("http://x/v1", "daimon-charla", post_fn=fake_post)
    backend.generate([ChatMessage(role="user", content="hola")])

    (linea,) = _leer(tmp_path / "velocidad.jsonl")
    assert linea["model"] == "daimon-charla"
    assert linea["escribe_tps"] == pytest.approx(44.0)
    assert linea["n"] == 40


def test_cloud_backend_streaming_registra_una_vez_al_cerrar(tmp_path, monkeypatch):
    monkeypatch.setenv("DAIMON_RUN_DIR", str(tmp_path))

    def chunks(*_args):
        yield {"model": "daimon-charla", "choices": [{"delta": {"content": "hola"}}]}
        yield {"model": "daimon-charla", "choices": [{"delta": {"content": " mundo"}}]}
        yield {
            "model": "daimon-charla",
            "choices": [{"delta": {}, "finish_reason": "stop"}],
            "timings": _timings(40, tps=44.0),
        }

    backend = OpenAICompatBackend("http://x/v1", "daimon-charla", stream_fn=chunks)
    gen = backend.generate_stream([ChatMessage(role="user", content="hola")])
    for _ in gen:
        pass

    lineas = _leer(tmp_path / "velocidad.jsonl")
    assert len(lineas) == 1
    assert lineas[0]["model"] == "daimon-charla"
