"""La calculadora del chat le pregunta a host-rs (29/11/2026), y si no puede sigue con la de Python.

Es el primer uso de la calculadora pasada a Rust (`daimon-tools/src/calc`). Lo que da cada una lo
comprueba el acuerdo (`calc/paridad_frases.jsonl`); acá se prueba el cable: qué se le cree a
host-rs, cuándo se cae al respaldo y que eso queda dicho.
"""

from __future__ import annotations

import logging

import pytest
from fastapi.testclient import TestClient

from daimon_host.backends import BackendResult, ChatMessage
from daimon_host.server import create_app
from daimon_host.tools import calculator
from daimon_host.tools.calculator import CalcAnswer, answer_text, find_with_host_rs
from daimon_host.tools.registry import build_default_registry

CUENTA = "¿Cuánto es 23 por 7.650?"
CONOCE = ["calcular", "reloj"]
#: Lo que contestaría host-rs, con una respuesta que la de Python nunca escribiría: así se ve de dónde salió.
DE_RUST = {
    "tool": "calcular",
    "result": {"expresion": "23*7650", "resultado": "175.950", "exacto": True},
    "say": "",
    "answer": "Da 175.950. (escrito por host-rs)",
    "tools": CONOCE,
}


@pytest.fixture(autouse=True)
def _sin_avisos_viejos():
    calculator._FAILURES.clear()
    yield
    calculator._FAILURES.clear()


def _host_rs(respuesta: dict, pedidos: list | None = None):
    def post(url: str, payload: dict) -> dict:
        if pedidos is not None:
            pedidos.append((url, payload))
        return respuesta

    return post


def _caido(_url: str, _payload: dict) -> dict:
    raise ConnectionRefusedError("sin host-rs")


def test_la_cuenta_la_encuentra_host_rs_y_la_respuesta_viene_escrita_de_alla():
    pedidos: list = []
    encontrada = find_with_host_rs(CUENTA, _host_rs(DE_RUST, pedidos))
    assert encontrada == DE_RUST["result"] and isinstance(encontrada, CalcAnswer)
    assert answer_text(encontrada) == "Da 175.950. (escrito por host-rs)"
    ((url, payload),) = pedidos
    assert url.endswith("/v1/tools/detect") and payload["text"] == CUENTA and payload["tz"]


def test_si_host_rs_dice_que_no_es_una_cuenta_se_le_cree_y_python_no_opina():
    # El mensaje es una cuenta para la de Python; host-rs contestó otra cosa y manda host-rs.
    assert find_with_host_rs(CUENTA, _host_rs({"tool": None, "tools": CONOCE})) is None
    del_reloj = {"tool": "reloj", "result": {"hoy": "domingo"}, "say": "…", "tools": CONOCE}
    assert find_with_host_rs(CUENTA, _host_rs(del_reloj)) is None


def test_una_cuenta_que_no_se_puede_hacer_vuelve_con_su_error_y_sin_respuesta_escrita():
    fallida = {
        "tool": "calcular",
        "result": {"expresion": "5/0", "error": "no se puede dividir por cero"},
        "say": "",
        "tools": CONOCE,
    }
    encontrada = find_with_host_rs("¿Cuánto es 5 dividido 0?", _host_rs(fallida))
    assert encontrada == {"expresion": "5/0", "error": "no se puede dividir por cero"}
    assert answer_text(encontrada) is None


def test_con_un_host_rs_anterior_la_cuenta_la_hace_python_y_queda_dicho_una_vez(caplog):
    # Un binario compilado antes de la mudanza contesta «no disparó» a cualquier cuenta y no dice
    # qué herramientas conoce: sin esto la calculadora quedaba apagada sin que nada lo avisara.
    viejo = _host_rs({"tool": None})
    with caplog.at_level(logging.WARNING, logger="daimon_host.tools.calculator"):
        primera = find_with_host_rs(CUENTA, viejo)
        find_with_host_rs(CUENTA, viejo)
    assert primera == {"expresion": "23*7650", "resultado": "175.950", "exacto": True}
    assert not isinstance(primera, CalcAnswer)
    avisos = [r.getMessage() for r in caplog.records]
    assert len(avisos) == 1 and "anterior al 29/11/2026" in avisos[0] and "Recompilalo" in avisos[0]


def test_si_host_rs_no_contesta_la_cuenta_la_hace_python_y_queda_dicho_una_vez(caplog):
    with caplog.at_level(logging.WARNING, logger="daimon_host.tools.calculator"):
        primera = find_with_host_rs(CUENTA, _caido)
        find_with_host_rs(CUENTA, _caido)
        assert find_with_host_rs("hola, ¿cómo va?", _caido) is None
    assert primera["resultado"] == "175.950"
    avisos = [r.getMessage() for r in caplog.records]
    assert len(avisos) == 1 and "no contestó" in avisos[0] and "la hace Python" in avisos[0]


def test_cuando_host_rs_vuelve_un_corte_nuevo_se_avisa_de_nuevo(caplog):
    with caplog.at_level(logging.WARNING, logger="daimon_host.tools.calculator"):
        find_with_host_rs(CUENTA, _caido)
        find_with_host_rs(CUENTA, _host_rs(DE_RUST))
        find_with_host_rs(CUENTA, _caido)
    assert len(caplog.records) == 2


class NoDeberiaHablar:
    name = "local"
    model_id = "local-chico"

    def __init__(self) -> None:
        self.calls = 0
        self.vio: list[str] = []

    def generate(self, messages: list[ChatMessage], **_kwargs) -> BackendResult:
        self.calls += 1
        self.vio = [str(m.content) for m in messages]
        return BackendResult(content="Da 6.781.", model_id=self.model_id, confidence=0.9)


def _chat(local: NoDeberiaHablar, respuesta_de_host_rs: dict, pregunta: str) -> str:
    app = create_app(
        local_backend=local,
        cloud_backend=None,
        tool_registry=build_default_registry(
            calc_post=_host_rs(respuesta_de_host_rs), clock_post=_host_rs({"tool": None})
        ),
    )
    response = TestClient(app).post(
        "/v1/chat/completions",
        json={"model": "local", "routing_mode": "local", "messages": [{"role": "user", "content": pregunta}]},
    )
    assert response.status_code == 200
    return response.json()["choices"][0]["message"]["content"]


def test_en_el_chat_la_respuesta_es_la_que_escribio_host_rs_y_el_modelo_no_se_llama():
    local = NoDeberiaHablar()
    assert _chat(local, DE_RUST, CUENTA) == "Da 175.950. (escrito por host-rs)"
    assert local.calls == 0


def test_en_el_chat_una_cuenta_leida_a_medias_no_se_da_por_respuesta():
    # Con cuenta afuera de lo resuelto, lo de host-rs es un dato: el turno sigue su camino (el paso
    # de las cuentas de enunciado, o el modelo) y nunca contesta «Da 150.» (20/11/2026: «Da 175.950.»).
    local = NoDeberiaHablar()
    parcial = {
        "tool": "calcular",
        "result": {"expresion": "100+50", "resultado": "150", "exacto": True, "parcial": True},
        "say": "",
        "tools": CONOCE,
    }
    contenido = _chat(local, parcial, "¿Cuánto es 100 más 50 menos el 10 %?")
    assert not contenido.startswith("Da 150.")
