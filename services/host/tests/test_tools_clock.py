"""El reloj del chat: el host de Python le pregunta a host-rs y arma el turno con lo que vuelve.

Qué frases lo disparan y cómo se dice la fecha se prueba en Rust
(`services/host-rs/crates/daimon-tools/src/clock.rs`); acá, el cliente y su lugar en el registro.
"""

from __future__ import annotations

import json
import logging

import pytest

from daimon_host.tools import ToolError
from daimon_host.tools import clock as clock_module
from daimon_host.tools.clock import build_clock_tool
from daimon_host.tools.registry import build_default_registry

FACTS = {
    "hoy": "sábado 28 de noviembre de 2026",
    "mañana": "domingo 29 de noviembre de 2026",
    "pasado mañana": "lunes 30 de noviembre de 2026",
    "ayer": "viernes 27 de noviembre de 2026",
    "hora": "01:30",
    "fecha_iso": "2026-11-28",
    "zona": "Europe/Madrid",
}
SAID = "Dato del reloj de la casa: hoy es sábado 28 de noviembre de 2026 y son las 01:30 (zona Europe/Madrid)."


class FakeHostRs:
    """host-rs de mentira: anota lo que le piden y contesta como el de verdad."""

    def __init__(self, *, fires: bool = True) -> None:
        self.fires = fires
        self.calls: list[tuple[str, dict]] = []

    def __call__(self, url: str, payload: dict) -> dict:
        self.calls.append((url, payload))
        if url.endswith("/v1/tools/detect") and not self.fires:
            return {"tool": None}
        return {"tool": "reloj", "result": dict(FACTS), "say": SAID}


@pytest.fixture(autouse=True)
def _sin_fallas_anotadas() -> None:
    clock_module._FAILURES.clear()  # noqa: SLF001


def test_le_manda_a_host_rs_el_mensaje_y_la_zona_de_la_casa(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("DAIMON_TZ", "Europe/Madrid")
    monkeypatch.setenv("DAIMON_HOST_RS_URL", "http://127.0.0.1:9/")
    host_rs = FakeHostRs()
    dato = build_clock_tool(host_rs).detect("¿Qué día es hoy?")  # type: ignore[misc]
    assert host_rs.calls == [
        ("http://127.0.0.1:9/v1/tools/detect", {"text": "¿Qué día es hoy?", "tz": "Europe/Madrid"})
    ]
    assert dato == FACTS


def test_si_host_rs_dice_que_no_dispara_no_hay_reloj(caplog: pytest.LogCaptureFixture) -> None:
    with caplog.at_level(logging.WARNING, logger="daimon_host.tools.clock"):
        assert build_clock_tool(FakeHostRs(fires=False)).detect("Hola, ¿quién sos?") is None  # type: ignore[misc]
    # Que no dispare es lo normal: no es una falla y no se avisa.
    assert not caplog.records


def test_lo_que_dispara_otra_herramienta_de_host_rs_no_es_del_reloj(caplog: pytest.LogCaptureFixture) -> None:
    def otra(_url: str, _payload: dict) -> dict:
        return {"tool": "calcular", "result": {"resultado": 1776}, "say": "37 por 48 es 1.776."}

    with caplog.at_level(logging.WARNING, logger="daimon_host.tools.clock"):
        assert build_clock_tool(otra).detect("¿Cuánto es 37 por 48?") is None  # type: ignore[misc]
    assert not caplog.records


def test_al_modelo_va_la_frase_y_a_la_traza_solo_el_dato() -> None:
    reloj = build_clock_tool(FakeHostRs())
    dato = reloj.detect("¿qué hora es?")  # type: ignore[misc]
    assert reloj.say(dato) == SAID  # type: ignore[misc]
    # La traza del turno la ve la app: la consigna para el modelo no viaja ahí.
    assert "say" not in dato and SAID not in json.dumps(dato, ensure_ascii=False)


def test_host_rs_caido_deja_el_chat_sin_reloj_y_lo_dice_una_vez(caplog: pytest.LogCaptureFixture) -> None:
    def caido(_url: str, _payload: dict) -> dict:
        raise ConnectionRefusedError("puerto cerrado")

    reloj = build_clock_tool(caido)
    with caplog.at_level(logging.WARNING, logger="daimon_host.tools.clock"):
        assert reloj.detect("¿qué hora es?") is None  # type: ignore[misc]
        assert reloj.detect("¿qué día es hoy?") is None  # type: ignore[misc]
    avisos = [r for r in caplog.records if "reloj APAGADO" in r.getMessage()]
    assert len(avisos) == 1 and "puerto cerrado" in avisos[0].getMessage()


def test_una_respuesta_rota_de_host_rs_tampoco_rompe_el_chat(caplog: pytest.LogCaptureFixture) -> None:
    reloj = build_clock_tool(lambda _url, _payload: {"tool": "reloj"})
    with caplog.at_level(logging.WARNING, logger="daimon_host.tools.clock"):
        assert reloj.detect("¿qué hora es?") is None  # type: ignore[misc]
    assert any("reloj APAGADO" in r.getMessage() for r in caplog.records)


def test_pedido_por_nombre_va_a_la_ruta_del_reloj_y_si_falla_se_ve(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("DAIMON_TZ", "Europe/Madrid")
    host_rs = FakeHostRs()
    reloj = build_clock_tool(host_rs)
    assert reloj.say(reloj.executor({})) == SAID  # type: ignore[misc]
    assert host_rs.calls[0][0].endswith("/v1/tools/native/reloj") and host_rs.calls[0][1] == {"tz": "Europe/Madrid"}

    def caido(_url: str, _payload: dict) -> dict:
        raise ConnectionRefusedError("puerto cerrado")

    with pytest.raises(ToolError, match="host-rs no dio la hora"):
        build_clock_tool(caido).executor({})


def test_el_registro_lo_dispara_solo_y_la_cuenta_sigue_siendo_de_la_calculadora() -> None:
    host_rs = FakeHostRs()
    registro = build_default_registry(clock_post=host_rs)
    herramienta, datos = registro.detect("¿Qué día es hoy?")  # type: ignore[misc]
    assert herramienta.name == "reloj" and {"hoy", "hora"} <= set(datos)
    # La calculadora va antes: por una cuenta a host-rs ni se le pregunta.
    antes = len(host_rs.calls)
    assert registro.detect("¿Cuánto es 37 por 48?")[0].name == "calcular"  # type: ignore[index]
    assert len(host_rs.calls) == antes
    assert build_default_registry(clock_post=FakeHostRs(fires=False)).detect("Hola, ¿cómo estás?") is None
