"""Hallazgos del /optimus del 21/11/2026 sobre la calculadora: cada uno, reproducido antes de arreglarlo."""

from __future__ import annotations

from fractions import Fraction

import pytest

from daimon_host.tools.calc_guard import mentions, solved_in, with_exact_result
from daimon_host.tools.calculator import find_calculation, format_number


@pytest.mark.parametrize(
    ("mensaje", "resultado"),
    [
        ("¿Cuánto es -5 + 3?", "-2"),
        ("Calculá -10 / 2", "-5"),
        ("cuánto es -20 * 3", "-60"),
        ("¿Cuánto es (-4) al cuadrado?", "16"),
    ],
)
def test_el_signo_de_adelante_no_se_pierde(mensaje, resultado):
    """«-5 + 3» contestaba «Da 8.» sin modelo: la cuenta se cortaba después del signo."""
    assert find_calculation(mensaje)["resultado"] == resultado


def test_un_guion_pegado_a_una_palabra_no_es_un_signo():
    assert find_calculation("cuánto es la fase-2 + 3")["expresion"] == "2 + 3"
    assert find_calculation("¿Cuánto es 10 - 5?")["resultado"] == "5"


def test_un_bot_que_contesta_bien_un_negativo_no_recibe_una_correccion_falsa():
    assert with_exact_result("Da -2.", solved_in("¿Cuánto es -5 + 3?")) == "Da -2."


def test_mas_un_porcentaje_no_se_come_el_numero_de_un_porcentaje_anterior():
    """«15 % de 200 más 10 %» resolvía `(200)*(1+10/100)`: el 15 % desaparecía."""
    found = find_calculation("¿Cuánto es 15 % de 200 más 10 %?")
    assert found is None or "15" in found["expresion"]
    # Lo que ya andaba, sigue.
    assert find_calculation("¿Cuánto es 1.000 más 10 % de 500?")["resultado"] == "1.050"
    assert find_calculation("¿Cuánto es 1.500 más el 21 %?")["resultado"] == "1.815"


def test_una_fecha_con_anio_nunca_es_una_division():
    """«¿Cuánto es 12/11/2026?» contestaba «Da 0,0005384546» sin modelo."""
    assert find_calculation("¿Cuánto es 12/11/2026?") is None
    assert find_calculation("¿Cuánto es 10/3?")["fraccion"] == "10/3"


@pytest.mark.parametrize(
    ("resultado", "respuesta", "esta"),
    [
        ("7.335,5", "Da 7.335,50.", True),
        ("0,5", "Da 0,50.", True),
        ("0,5", "Da 0.50.", True),
        ("7.335", "Da 7.335,00", True),
        ("7.335", "Da 7.335.000", False),
        ("7.335", "Da 7.335.", True),
        ("7.335", "Son 17.335", False),
        ("7.335,5", "Da 7.335,55", False),
    ],
)
def test_el_resultado_se_reconoce_con_ceros_de_mas_y_no_dentro_de_otro_numero(resultado, respuesta, esta):
    assert mentions({"resultado": resultado}, respuesta) is esta


def test_al_mostrar_se_redondea_como_en_la_escuela():
    """2,345 a dos decimales salía 2,34 (redondeo al par)."""
    assert format_number(Fraction(2345, 1000), 2) == "2,35"
    assert format_number(Fraction(5, 2), 0) == "3"
    assert format_number(Fraction(-2345, 1000), 2) == "-2,35"
    assert format_number(Fraction(1, 3), 2) == "0,33"
