"""Las cuentas de enunciado con unidades mezcladas (29/11/2026).

El modelo local arma bien la cuenta y no convierte unidades («7 horas por día… en 3 semanas» →
`7*3`). La conversión la hace host-rs sobre el enunciado (`daimon-tools/src/statement.rs`, probado
allá); acá se prueba lo que hace el paso de Python con eso, y el control que pide un reintento
cuando la cuenta del modelo no cierra con el enunciado.
"""

from __future__ import annotations

import json
import logging

import pytest

from daimon_host.tools import word_problem
from daimon_host.tools.calculator import answer_text
from daimon_host.tools.word_problem import calculation_from_statement, suspicious


def _modelo(*expresiones: str):
    """Un modelo que contesta, en orden, estas expresiones; guarda lo que se le preguntó."""
    preguntas: list[str] = []
    pendientes = list(expresiones)

    def ask(question: str) -> str:
        preguntas.append(question)
        return json.dumps({"expresion": pendientes.pop(0)})

    ask.preguntas = preguntas  # type: ignore[attr-defined]
    return ask


def _host_rs(**respuesta):
    return lambda _text: respuesta


def test_el_modelo_recibe_el_enunciado_ya_convertido_y_la_respuesta_dice_que_se_convirtio():
    ask = _modelo("7*21")
    normalizado = _host_rs(
        text="Duermo 7 horas por día. ¿Cuántas horas duermo en 21 días?", notes=["3 semanas = 21 días"]
    )
    resultado = calculation_from_statement(
        "Duermo 7 horas por día. ¿Cuántas horas duermo en 3 semanas?", ask=ask, normalize=normalizado
    )
    assert ask.preguntas == ["Duermo 7 horas por día. ¿Cuántas horas duermo en 21 días?"]
    assert resultado == {
        "expresion": "7*21",
        "resultado": "147",
        "exacto": True,
        "conversiones": ["3 semanas = 21 días"],
    }
    assert answer_text(resultado) == "Da 147.\n\n`7*21 = 147`\n3 semanas = 21 días."


def test_si_la_pregunta_se_hizo_en_otra_unidad_el_resultado_vuelve_a_la_pedida():
    normalizado = _host_rs(
        text="Una pileta de 40000 litros se llena a 500 litros por hora. ¿Cuántas horas tarda?",
        notes=["la cuenta sale en horas y se pasa a días"],
        result={"op": "/", "by": "24", "from": "horas", "to": "días"},
    )
    resultado = calculation_from_statement(
        "Una pileta de 40.000 litros se llena a 500 litros por hora. ¿Cuántos días tarda?",
        ask=_modelo("40000/500"),
        normalize=normalizado,
    )
    assert resultado["expresion"] == "(40000/500)/24" and resultado["fraccion"] == "10/3"


@pytest.mark.parametrize("conversion", [{"op": "+", "by": "24"}, {"op": "/", "by": "24); import os"}, {"op": "/"}, "x"])
def test_una_conversion_del_resultado_que_no_es_una_cuenta_simple_no_se_aplica(conversion):
    normalizado = _host_rs(text="¿Cuántas horas son 2 tandas de 3?", result=conversion)
    resultado = calculation_from_statement(
        "¿Cuántas horas son 2 tandas de 3?", ask=_modelo("2*3"), normalize=normalizado
    )
    assert resultado["expresion"] == "2*3"


def test_una_pregunta_que_solo_pide_pasar_de_unidad_no_llama_al_modelo():
    ask = _modelo()
    normalizado = _host_rs(text="Una película dura 135 minutos. ¿Cuántas horas dura?", direct="135/60")
    resultado = calculation_from_statement(
        "Una película dura 135 minutos. ¿Cuántas horas dura?", ask=ask, normalize=normalizado
    )
    assert ask.preguntas == []
    assert resultado == {"expresion": "135/60", "resultado": "2,25", "exacto": True, "fraccion": "9/4"}


def test_sin_nada_que_convertir_todo_sigue_como_antes():
    ask = _modelo("37*1849")
    normalizado = _host_rs(text="Compré 37 cajas a 1849 pesos cada una. ¿Cuánto gasté?")
    resultado = calculation_from_statement(
        "Compré 37 cajas a 1.849 pesos cada una. ¿Cuánto gasté?", ask=ask, normalize=normalizado
    )
    assert resultado == {"expresion": "37*1849", "resultado": "68.413", "exacto": True}
    assert answer_text(resultado) == "Da 68.413.\n\n`37*1849 = 68.413`"


def test_si_host_rs_no_contesta_el_enunciado_va_sin_convertir_y_queda_dicho_una_vez(caplog):
    # El conftest apunta host-rs a un puerto donde no hay nadie.
    word_problem._FAILURES.clear()
    with caplog.at_level(logging.WARNING, logger="daimon_host.tools.word_problem"):
        primera = _modelo("7*3000")
        calculation_from_statement("Duermo 7 horas por día. ¿Cuántas horas duermo en 3.000 semanas?", ask=primera)
        calculation_from_statement("Duermo 7 horas por día. ¿Cuántas horas duermo en 3 semanas?", ask=_modelo("7*3"))
    # Sin host-rs, al menos los números van en punto decimal, como siempre.
    assert primera.preguntas == ["Duermo 7 horas por día. ¿Cuántas horas duermo en 3000 semanas?"]
    avisos = [r.getMessage() for r in caplog.records if "statement" in r.getMessage()]
    assert len(avisos) == 1 and "sin convertir unidades" in avisos[0]
    word_problem._FAILURES.clear()


# --- el control: la cuenta del modelo contra el enunciado -----------------------------------------


@pytest.mark.parametrize(
    ("pregunta", "expresion", "dice"),
    [
        # El 120 lo copió de un ejemplo de la consigna.
        ("Un sueldo de 720000 sube 9 %. ¿Cuánto queda?", "720000*120/100", "falta usar el 9 %"),
        (
            "De 250 encuestados, 90 dijeron que sí. ¿Qué porcentaje es?",
            "90/25*100",
            "pusiste 25 y en la pregunta dice 250",
        ),
        ("De 80 preguntas contesté bien 68. ¿Qué porcentaje es?", "68/8*100", "pusiste 8 y en la pregunta dice 80"),
        ("Compré 1200 tornillos a 15 cada uno", "200*15", "pusiste 200 y en la pregunta dice 1200"),
    ],
)
def test_lo_que_no_cierra_con_el_enunciado_se_nota(pregunta, expresion, dice):
    assert suspicious(pregunta, expresion) == dice


@pytest.mark.parametrize(
    ("pregunta", "expresion"),
    [
        ("Un sueldo de 720000 sube 9 %. ¿Cuánto queda?", "720000*(1+9/100)"),
        ("Un sueldo de 720000 sube 9 %. ¿Cuánto queda?", "720000*109/100"),
        ("Un sueldo de 720000 sube 9 %. ¿Cuánto queda?", "720000*1.09"),
        ("Una heladera de 900000 tiene 20 % de descuento. ¿Cuánto pago?", "900000*0.8"),
        ("De 250 encuestados, 90 dijeron que sí. ¿Qué porcentaje es?", "90/250*100"),
        # Un 2 suelto es «el doble», no un 250 cortado; y un número que no viene del enunciado no alcanza.
        ("Tengo 250 y me dan el doble. ¿Cuánto tengo?", "250+250*2"),
        ("Trabajo de lunes a viernes 8 horas. ¿Cuántas horas trabajo en 4 semanas?", "8*5*4"),
        ("Tengo 100 y gasto 10 y 1. ¿Cuánto queda?", "100-10-1"),
        # El 2 es «el doble»; que 25 empiece con 2 no dice nada (dato de más en el enunciado).
        ("Pido el doble de 8 pizzas para 25 personas. ¿Cuántas pizzas pido?", "2*8"),
        ("Compré 37 cajas a 1849 pesos cada una. ¿Cuánto gasté?", "37*1849"),
    ],
)
def test_una_cuenta_que_cierra_no_levanta_sospecha(pregunta, expresion):
    assert suspicious(pregunta, expresion) is None


def test_con_una_sospecha_se_le_pide_al_modelo_que_revise_una_vez():
    ask = _modelo("720000*120/100", "720000*(1+9/100)")
    normalizado = _host_rs(text="Un sueldo de 720000 sube 9 %. ¿Cuánto queda?")
    resultado = calculation_from_statement(
        "Un sueldo de 720.000 sube 9 %. ¿Cuánto queda?", ask=ask, normalize=normalizado
    )
    assert resultado["resultado"] == "784.800"
    assert ask.preguntas == [
        "Un sueldo de 720000 sube 9 %. ¿Cuánto queda?",
        "Un sueldo de 720000 sube 9 %. ¿Cuánto queda?\n(Revisá la cuenta: falta usar el 9 %.)",
    ]


def test_si_el_modelo_insiste_no_hay_cuenta_que_afirmar():
    ask = _modelo("720000*120/100", "720000*120/100")
    normalizado = _host_rs(text="Un sueldo de 720000 sube 9 %. ¿Cuánto queda?")
    assert (
        calculation_from_statement("Un sueldo de 720.000 sube 9 %. ¿Cuánto queda?", ask=ask, normalize=normalizado)
        is None
    )
    assert len(ask.preguntas) == 2
