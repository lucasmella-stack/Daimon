"""La calculadora: cuentas exactas que no dependen del modelo (12/11/2026)."""

from __future__ import annotations

import asyncio
import json
from fractions import Fraction
from pathlib import Path
from types import SimpleNamespace

import pytest

from daimon_host import chat_pipeline as cp
from daimon_host.agents.tool_schemas import openai_tool_schemas
from daimon_host.backends import ChatMessage
from daimon_host.bots.store import CREATOR_THREAD, BotStore
from daimon_host.bots.tools import CALCULAR, BotTools
from daimon_host.tools import ToolError, ToolRegistry, build_default_registry
from daimon_host.tools.calculator import (
    answer_text,
    build_calculator_tool,
    calculate,
    describe,
    evaluate,
    find_calculation,
    format_number,
    to_expression,
)

# -- la cuenta ------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("expression", "expected"),
    [
        ("0.1 + 0.2", Fraction(3, 10)),
        ("2 ** 64", Fraction(2**64)),
        ("2 ^ 10", Fraction(1024)),
        ("(17 - 9) - 3", Fraction(5)),
        ("7 // 2", Fraction(3)),
        ("7 % 3", Fraction(1)),
        ("-3 * -3", Fraction(9)),
        ("1 / 3 * 3", Fraction(1)),
        ("sqrt(9/4)", Fraction(3, 2)),
        ("round(2.675, 2)", Fraction(268, 100)),
        ("max(3, 8, 5) - min(4, 2)", Fraction(6)),
        ("abs(-12.5)", Fraction(25, 2)),
    ],
)
def test_the_calculations_are_exact(expression, expected):
    assert evaluate(expression) == expected


@pytest.mark.parametrize(
    ("expression", "expected"),
    [
        ("7 // 2", Fraction(3)),
        ("-7 // 2", Fraction(-4)),
        ("7.5 // 2", Fraction(3)),
        ("(7 // 2) / 2", Fraction(3, 2)),
        ("(7 // 2) ** 2", Fraction(9)),
        ("round(7 // 2, 1)", Fraction(3)),
        # Con el entero suelto, la potencia seguía en decimales y esto daba 14.
        ("10 ** abs(31 // -0.5) % 15", Fraction(10)),
    ],
)
def test_floor_division_is_exact_like_the_rest(expression, expected):
    value = evaluate(expression)
    assert isinstance(value, Fraction) and value == expected


def test_floor_division_is_answered_as_exact():
    # En la app salía «Da aproximadamente 3.» (29/11/2026).
    found = find_calculation("¿Cuánto es 7 // 2?")
    assert found == {"expresion": "7 // 2", "resultado": "3", "exacto": True}
    assert answer_text(found) == "Da 3.\n\n`7 // 2 = 3`"
    # Con un decimal de por medio sigue siendo un decimal, y se dice.
    assert describe(evaluate("7 // sqrt(4.0001)"))["exacto"] is False


def test_functions_that_cannot_be_exact_come_back_as_decimals():
    assert evaluate("sqrt(2)") == pytest.approx(1.41421356237)
    assert evaluate("log(8, 2)") == pytest.approx(3)
    assert evaluate("sin(pi / 2)") == pytest.approx(1)


@pytest.mark.parametrize(
    "expression",
    [
        "__import__('os').system('ls')",
        "().__class__",
        "open('/etc/passwd')",
        "x + 1",
        "[1, 2]",
        "lambda: 1",
        "'texto' * 3",
        "sqrt(x=4)",
        "2 if 1 else 3",
    ],
)
def test_anything_that_is_not_a_calculation_is_refused(expression):
    with pytest.raises(ToolError):
        evaluate(expression)


@pytest.mark.parametrize(
    ("expression", "reason"),
    [
        ("1 / 0", "dividir por cero"),
        ("5 % 0", "dividir por cero"),
        ("9 ** 9 ** 9", "exponente"),
        ("10 ** 999 * 10 ** 999", "dígitos"),
        ("(-8) ** 0.5", "real"),
        ("sqrt(-1)", "negativo"),
        ("log(0)", "logaritmo"),
        ("0 ** -1", "cero"),
        ("+".join(["1"] * 200), "larga"),
        ("1" * 401, "caracteres"),
        ("", "ninguna"),
        ("2 +", "bien escrita"),
    ],
)
def test_impossible_or_huge_calculations_fail_saying_why(expression, reason):
    with pytest.raises(ToolError, match=reason):
        evaluate(expression)


@pytest.mark.parametrize(
    ("value", "text"),
    [
        (Fraction(1234567), "1.234.567"),
        (Fraction(123456789, 100), "1.234.567,89"),
        (Fraction(-5, 2), "-2,5"),
        (Fraction(1, 3), "0,3333333333"),
        (Fraction(0), "0"),
        (2.0, "2"),
        (1.5e-11, "0"),
    ],
)
def test_numbers_are_written_as_in_argentina(value, text):
    assert format_number(value) == text


# -- encontrar la cuenta en un mensaje ----------------------------------------------------


@pytest.mark.parametrize(
    ("message", "result"),
    [
        ("¿Cuánto es 37 por 48?", "1.776"),
        ("calculá el 15% de 2.300", "345"),
        ("¿cuánto es el 21 por ciento de 1.500,50?", "315,105"),
        ("¿cuánto da la raíz de 144?", "12"),
        ("cuánto es 0,1 + 0,2", "0,3"),
        ("resultado de (3+4)*2^10", "7.168"),
        ("cuánto es 1.500,25 dividido por 3", "500,0833333333"),
        ("calculá 3 dividido 4", "0,75"),
        ("cuánto es 2 elevado a 64", "18.446.744.073.709.551.616"),
        ("cuánto es 12 al cuadrado más 1", "145"),
        ("¿cuánto es 3x4?", "12"),
        ("cuánto son 100 menos 37", "63"),
    ],
)
def test_a_calculation_in_a_spanish_message_is_found_and_solved(message, result):
    found = find_calculation(message)
    assert found is not None and found["resultado"] == result


@pytest.mark.parametrize(
    "message",
    [
        "la reunión es el 12/11/2026, ¿cuánto falta?",
        "llamame al 11-4567-8901",
        "nos vemos de 9-17 en la oficina",
        "tengo 3 reuniones a las 9, 11 y 15, ¿cuánto tiempo libre me queda?",
        "37 por 48",  # sin pista de cuenta no se dispara: el modelo charla tranquilo
        "hola, ¿cómo andás?",
        "¿cuánto es?",
    ],
)
def test_without_a_calculation_nothing_fires(message):
    assert find_calculation(message) is None


def test_an_impossible_calculation_is_told_to_the_model_instead_of_left_to_it():
    assert find_calculation("¿cuánto es 7 dividido 0?") == {"expresion": "7/0", "error": "no se puede dividir por cero"}
    assert "exponente" in find_calculation("cuánto es 9**9**9")["error"]


def test_a_rounded_result_says_so_and_carries_the_exact_fraction():
    found = find_calculation("cuánto es 10 dividido 3")
    assert found["redondeado"] is True and found["fraccion"] == "10/3" and found["exacto"] is True


def test_the_tool_takes_an_expression_or_a_spanish_sentence():
    assert calculate({"expresion": "(17 - 9) - 3"})["resultado"] == "5"
    assert calculate({"expresion": "2.300 * 15 / 100"})["resultado"] == "345"
    assert calculate({"expresion": "el 15 % de 2.300"})["resultado"] == "345"
    with pytest.raises(ToolError):
        calculate({"expresion": "hola"})


# -- el chat y los bots -----------------------------------------------------------------


def test_the_chat_solves_the_calculation_and_the_model_only_tells_it():
    tools = ToolRegistry()
    tools.register(build_calculator_tool())
    question = ChatMessage(role="user", content="Che, ¿cuánto es el 15 % de 2.300?")

    messages, calls = cp._run_matching_tool(SimpleNamespace(tools=tools), [question])

    assert calls[0]["tool"] == "calcular" and calls[0]["ok"]
    assert messages[0].role == "system" and '"resultado": "345"' in messages[0].content
    assert messages[1] is question


def test_a_chat_without_a_calculation_goes_on_untouched():
    tools = ToolRegistry()
    tools.register(build_calculator_tool())
    question = ChatMessage(role="user", content="Hola, ¿cómo andás?")
    assert cp._run_matching_tool(SimpleNamespace(tools=tools), [question]) == ([question], None)


def test_a_keyword_tool_still_wins_over_the_calculator():
    from daimon_host.tools import Tool

    tools = ToolRegistry()
    tools.register(build_calculator_tool())
    tools.register(Tool("idott_locate", "d", {"properties": {}}, lambda p: {"donde": "casa"}, keywords=("idott",)))
    question = ChatMessage(role="user", content="idott: ¿cuánto es 2 + 2?")
    _, calls = cp._run_matching_tool(SimpleNamespace(tools=tools), [question])
    assert calls[0]["tool"] == "idott_locate"


def test_the_default_registry_always_has_the_calculator():
    assert build_default_registry().get("calcular") is not None


@pytest.fixture
def store(tmp_path):
    return BotStore(tmp_path / "bots.db")


def test_every_bot_and_the_creator_can_calculate(store):
    bot = store.create_bot(name="Contador", mission="Ayuda con cuentas")
    for thread in (CREATOR_THREAD, bot["id"]):
        tools = BotTools(store, thread)
        assert CALCULAR in tools.names()
        assert asyncio.run(tools.call("calcular", {"expresion": "(17 - 9) - 3"})) == "(17 - 9) - 3 = 5"
    assert (
        asyncio.run(tools.call("calcular", {"expresion": "10 / 3"}))
        == "10 / 3 = 3,3333333333 (exacto: 10/3) (redondeado)"
    )
    assert asyncio.run(tools.call("calcular", {"expresion": "1 / 0"})).startswith("Error: no se puede dividir")
    # El modelo a veces manda la frase entera: la cuenta imposible igual vuelve como error.
    assert asyncio.run(tools.call("calcular", {"expresion": "cuánto es 7 dividido 0"})).startswith("Error: no se puede")
    assert not tools.hizo_algo, "una cuenta no es un efecto: el turno puede reintentarse"


def test_the_calculator_contract_is_published_for_the_models():
    (schema,) = openai_tool_schemas(["calcular"])
    assert schema["function"]["parameters"]["required"] == ["expresion"]


# -- lo que encontró /optimus el 12/11/2026 ------------------------------------------------


def test_round_with_huge_digits_is_refused_instead_of_hanging():
    # `round(1, 10**9)` pedía 10**(10**9) y colgaba el host.
    with pytest.raises(ToolError, match="decimales"):
        evaluate("round(1 ,10**9)")
    # La mitad, hacia afuera (Python redondea al par: 2,345 → 2,34).
    assert evaluate("round(2.345, 2)") == Fraction(47, 20)
    assert evaluate("round(-2.345, 2)") == Fraction(-47, 20)
    assert evaluate("round(2.5)") == 3 and evaluate("round(1234, -2)") == 1200


def test_an_infinite_literal_is_a_tool_error():
    # Antes salía un ValueError que la herramienta de los bots no atrapaba.
    with pytest.raises(ToolError, match="grande"):
        calculate({"expresion": "1e999"})


@pytest.mark.parametrize(
    "message",
    [
        "el 12/11 tengo que pagar la cuota, el resultado lo veo mañana",
        "mi teléfono 11-2345-6789 y el resultado de la prueba fue bien",
    ],
)
def test_a_date_or_a_phone_is_not_a_calculation_even_with_a_cue(message):
    assert find_calculation(message) is None


@pytest.mark.parametrize(
    ("message", "result"),
    [
        ("cuánto es 10/3", "3,3333333333"),
        ("calculá 12/11", "1,0909090909"),
        ("cuánto es 12 / 11", "1,0909090909"),
        ("cuánto es 3.14159 * 2", "6,28318"),
        ("cuánto es 0.333 * 3", "0,999"),
        ("cuánto es 2^10", "1.024"),
        ("cuánto es 1.500 * 2", "3.000"),
    ],
)
def test_calculations_that_used_to_be_misread(message, result):
    assert find_calculation(message)["resultado"] == result


def test_between_two_equally_long_calculations_the_first_one_wins():
    # El desempate dependía del orden de un set (del hash): ahora es el que aparece antes.
    assert find_calculation("cuánto es 2+2 o 3*3")["expresion"] == "2+2"


def test_the_tool_separates_arguments_with_a_semicolon():
    # «2,3» es dos coma tres: entre argumentos va «;».
    assert calculate({"expresion": "min(2; 3) + max(4; 5)"})["resultado"] == "7"


def test_gives_the_same_as_the_rust_calculator():
    """Las cuentas de `daimon-tools/src/calc/paridad.jsonl` dan lo que dice el archivo.

    La calculadora se está pasando a Rust; mientras vivan las dos, ese archivo es el acuerdo: la de
    Rust lo comprueba en `calc/tests.rs`. Si una cambia de respuesta, falla acá o allá.
    """
    archivo = Path(__file__).resolve().parents[2] / "host-rs/crates/daimon-tools/src/calc/paridad.jsonl"
    casos = [json.loads(linea) for linea in archivo.read_text(encoding="utf-8").splitlines()]
    assert len(casos) >= 500
    for caso in casos:
        try:
            da = describe(evaluate(caso["cuenta"]))
        except ToolError as exc:
            da = {"error": str(exc), "mal": "bien escrita" in str(exc)}
        assert da == caso["da"], caso["cuenta"]


def test_finds_and_answers_the_same_as_the_rust_calculator():
    """Los mensajes de `calc/paridad_frases.jsonl` dan lo que dice el archivo: la expresión que se
    arma, la cuenta que se encuentra y la respuesta escrita.

    Es el acuerdo de la segunda mitad de la calculadora (encontrar la cuenta en la frase), que ya
    está también en Rust (`calc/find.rs`); la de Rust lo comprueba en `calc/find_tests.rs`.
    """
    archivo = Path(__file__).resolve().parents[2] / "host-rs/crates/daimon-tools/src/calc/paridad_frases.jsonl"
    casos = [json.loads(linea) for linea in archivo.read_text(encoding="utf-8").splitlines()]
    assert len(casos) >= 900
    for caso in casos:
        mensaje = caso["mensaje"]
        encontrada = find_calculation(mensaje)
        da = {
            "expresion_del_mensaje": to_expression(mensaje),
            "cuenta": encontrada,
            "respuesta": answer_text(encontrada) if encontrada else None,
        }
        assert da == caso["da"], mensaje


def test_a_power_too_big_for_a_float_says_so_in_words():
    # Al modelo le llegaba el texto crudo del error: «(34, 'Numerical result out of range')».
    with pytest.raises(ToolError, match="^el resultado es demasiado grande$"):
        evaluate("1234567 ** 999.723")
    assert find_calculation("¿Cuánto es 21 ** 999,46?") == {
        "expresion": "21 ** 999.46",
        "error": "el resultado es demasiado grande",
    }
