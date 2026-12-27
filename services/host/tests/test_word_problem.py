"""La cuenta de un enunciado: el modelo escribe la expresión y la calculadora la resuelve."""

from __future__ import annotations

import json
from types import SimpleNamespace

import httpx
import pytest

import daimon_host.chat_pipeline as cp
from daimon_host.backends import ChatMessage
from daimon_host.tools import ToolRegistry
from daimon_host.tools import word_problem as wp
from daimon_host.tools.calculator import build_calculator_tool, evaluate


def _escribe(expresion: str):
    return lambda _pregunta: json.dumps({"expresion": expresion})


def test_un_enunciado_se_resuelve_con_la_expresión_del_modelo():
    r = wp.calculation_from_statement(
        "Compré 37 cajas a 1849 pesos cada una. ¿Cuánto pagué en total?", ask=_escribe("37 * 1849")
    )

    assert r == {"expresion": "37 * 1849", "resultado": "68.413", "exacto": True}


def test_con_un_solo_número_también_entra():
    # Medido el 18/11: con el umbral en dos números, «segundos en 17 días» quedaba afuera (0 de 3).
    r = wp.calculation_from_statement("¿Cuántos segundos hay en 17 días?", ask=_escribe("17*24*3600"))

    assert r is not None and r["resultado"] == "1.468.800"


@pytest.mark.parametrize(
    "mensaje",
    [
        "Hola, ¿cómo andás?",  # sin números
        "Abrí el puerto 8080 y reiniciá el servicio",  # números, pero no pide una cantidad
        "¿Con qué línea importo Tailwind v4 en mi CSS?",
    ],
)
def test_lo_que_no_pide_una_cantidad_no_le_pregunta_nada_al_modelo(mensaje):
    consultas: list[str] = []

    def ask(pregunta: str) -> str:
        # Anota en vez de fallar: lo que `ask` tire se traga adentro, a propósito.
        consultas.append(pregunta)
        return json.dumps({"expresion": "1+1"})

    assert wp.calculation_from_statement(mensaje, ask=ask) is None
    assert consultas == []


@pytest.mark.parametrize(
    "respuesta",
    [
        json.dumps({"expresion": ""}),  # el modelo dice que no hay cuenta
        json.dumps({"expresion": "1849"}),  # un número copiado no es una cuenta
        json.dumps({"expresion": "__import__('os').system('ls')"}),  # no es aritmética
        json.dumps({"expresion": "37 * "}),  # mal escrita
        "no es json",
    ],
)
def test_una_respuesta_que_no_sirve_deja_el_turno_como_estaba(respuesta):
    assert wp.calculation_from_statement("¿Cuánto pagué por 37 cajas?", ask=lambda _p: respuesta) is None


def test_si_el_modelo_no_contesta_el_turno_sigue():
    def ask(_pregunta: str) -> str:
        raise httpx.ConnectError("caído")

    assert wp.calculation_from_statement("¿Cuánto pagué por 37 cajas a 1849?", ask=ask) is None


def test_al_modelo_local_se_le_pide_sólo_la_expresión_con_la_salida_restringida(monkeypatch):
    pedido: dict = {}

    def post(url, json=None, timeout=None):  # noqa: A002 — firma de httpx.post
        pedido.update(url=url, body=json, timeout=timeout)
        return httpx.Response(
            200,
            json={"choices": [{"message": {"content": '{"expresion": "250000-87365-41980"}'}}]},
            request=httpx.Request("POST", url),
        )

    monkeypatch.setattr(wp.httpx, "post", post)
    monkeypatch.setattr(
        wp,
        "local_endpoint",
        lambda: SimpleNamespace(
            chat_url="http://127.0.0.1:9/v1/chat/completions",
            payload=lambda **campos: {"model": "daimon-charla", **campos},
        ),
    )

    r = wp.calculation_from_statement("Tenía 250000 pesos y gasté 87365 y después 41980. ¿Cuánto me queda?")

    assert r is not None and r["resultado"] == "120.655"
    cuerpo = pedido["body"]
    assert cuerpo["response_format"]["json_schema"]["schema"]["required"] == ["expresion"]
    assert cuerpo["temperature"] == 0 and "tools" not in cuerpo
    assert cuerpo["messages"][-1] == {
        "role": "user",
        "content": "Tenía 250000 pesos y gasté 87365 y después 41980. ¿Cuánto me queda?",
    }
    assert pedido["timeout"] == wp.TIMEOUT_S


def _estado() -> SimpleNamespace:
    tools = ToolRegistry()
    tools.register(build_calculator_tool())
    return SimpleNamespace(tools=tools)


def test_en_el_chat_local_el_enunciado_llega_al_modelo_ya_resuelto(monkeypatch):
    monkeypatch.setattr(
        cp, "calculation_from_statement", lambda texto: wp.calculation_from_statement(texto, ask=_escribe("37*1849"))
    )
    pregunta = ChatMessage(role="user", content="Compré 37 cajas a 1849 pesos cada una. ¿Cuánto pagué?")

    messages, calls = cp._run_matching_tool(_estado(), [pregunta], word_problems=True)

    assert calls == [
        {"tool": "calcular", "ok": True, "result": {"expresion": "37*1849", "resultado": "68.413", "exacto": True}}
    ]
    assert messages[0].role == "system" and '"resultado": "68.413"' in messages[0].content
    assert messages[1] is pregunta


def test_la_cuenta_ya_escrita_no_consulta_al_modelo(monkeypatch):
    def nunca(_texto: str):
        raise AssertionError("el disparo directo ya la resolvió")

    monkeypatch.setattr(cp, "calculation_from_statement", nunca)
    pregunta = ChatMessage(role="user", content="¿Cuánto es 4387 por 219?")

    _, calls = cp._run_matching_tool(_estado(), [pregunta], word_problems=True)

    assert calls[0]["result"]["resultado"] == "960.753"


def test_un_turno_que_puede_salir_a_la_nube_no_hace_el_paso_extra(monkeypatch):
    def nunca(_texto: str):
        raise AssertionError("sólo en turnos locales")

    monkeypatch.setattr(cp, "calculation_from_statement", nunca)
    pregunta = ChatMessage(role="user", content="Compré 37 cajas a 1849 pesos cada una. ¿Cuánto pagué?")

    assert cp._run_matching_tool(_estado(), [pregunta]) == ([pregunta], None)


def test_el_turno_local_prende_el_paso_y_el_de_nube_no(monkeypatch):
    visto: list[bool] = []

    def espía(state, messages, *, word_problems=False):
        visto.append(word_problems)
        return messages, None

    monkeypatch.setattr(cp, "_run_matching_tool", espía)
    monkeypatch.setattr(cp, "_route_spore", lambda *_a, **_k: None)
    monkeypatch.setattr(cp, "_inject_knowledge", lambda m, enabled=True: (m, None))
    monkeypatch.setattr(cp, "_inject_memory", lambda m, private=False: (m, [], []))
    pregunta = [ChatMessage(role="user", content="¿Cuánto pagué por 37 cajas a 1849?")]

    cp.build_prompt_context(_estado(), pregunta, knowledge=False, stays_local=True)
    cp.build_prompt_context(_estado(), pregunta, knowledge=False, stays_local=False)

    assert visto == [True, False]


# -- porcentaje sobre un total (20/11/2026) -------------------------------------------------
# «Vendí 23 unidades a 7.650 y pagué 9 % de comisión» → el modelo escribía `23*7650 - 7650*0.09`.
# Medido con la charla del núcleo: 54 de 66 enunciados con la consigna de antes, 66 de 66 con la
# regla y tres ejemplos (`~/models/daimon/mediciones/2026-11-20/enunciados`).


def _pedido_al_modelo(monkeypatch, pregunta: str) -> list[dict]:
    visto: dict = {}

    def post(url, json=None, timeout=None):  # noqa: A002 — firma de httpx.post
        visto.update(body=json)
        return httpx.Response(
            200,
            json={"choices": [{"message": {"content": '{"expresion": "(23*7650)*(1-9/100)"}'}}]},
            request=httpx.Request("POST", url),
        )

    monkeypatch.setattr(wp.httpx, "post", post)
    monkeypatch.setattr(
        wp,
        "local_endpoint",
        lambda: SimpleNamespace(chat_url="http://127.0.0.1:9/v1/chat/completions", payload=lambda **campos: campos),
    )
    assert wp.calculation_from_statement(pregunta)["resultado"] == "160.114,5"
    return visto["body"]["messages"]


def test_la_consigna_dice_como_aplicar_un_porcentaje_a_un_total(monkeypatch):
    mensajes = _pedido_al_modelo(
        monkeypatch, "Vendí 23 unidades a 7.650 cada una y pagué 9 % de comisión. ¿Cuánto me queda?"
    )

    assert mensajes[0]["role"] == "system"
    assert "primero armá el total entre paréntesis" in mensajes[0]["content"]
    assert "(8*1200)*(1-5/100)" in mensajes[0]["content"]


def test_los_ejemplos_van_como_turnos_antes_de_la_pregunta_y_con_la_misma_salida(monkeypatch):
    mensajes = _pedido_al_modelo(
        monkeypatch, "Vendí 23 unidades a 7.650 cada una y pagué 9 % de comisión. ¿Cuánto me queda?"
    )

    turnos = mensajes[1:-1]
    assert [m["role"] for m in turnos] == ["user", "assistant"] * len(wp._EXAMPLES)
    assert len(wp._EXAMPLES) == 3
    for (pregunta, expresion), usuario, modelo in zip(wp._EXAMPLES, turnos[0::2], turnos[1::2], strict=True):
        assert usuario["content"] == pregunta
        # El modelo ve su propia respuesta en el formato que se le exige.
        assert json.loads(modelo["content"]) == {"expresion": expresion}
    assert mensajes[-1]["content"].startswith("Vendí 23 unidades a 7650")


@pytest.mark.parametrize(
    ("expresion", "valor"),
    [("(8*1200)*(1-5/100)", 9120), ("(2*90000)*(1+21/100)", 217800), ("5000-1200-800", 3000)],
)
def test_los_ejemplos_de_la_consigna_dan_lo_que_tienen_que_dar(expresion, valor):
    """Un ejemplo mal escrito le enseña la cuenta mal al modelo en cada pregunta."""
    assert expresion in [e for _q, e in wp._EXAMPLES]
    assert evaluate(expresion) == valor
