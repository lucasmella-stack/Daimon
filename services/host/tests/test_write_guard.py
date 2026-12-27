"""Ningún cambio borra en silencio una función o clase que ya estaba (medido con Gemma: 5 de 5 lo hacían)."""

from __future__ import annotations

from daimon_host.agents.write_guard import definitions, lost_definitions

CALC = "def suma(a, b):\n    return a + b\n\n\nclass Calc:\n    def doble(self, x):\n        return x * 2\n"


def test_python_definitions_include_methods():
    assert definitions("calc.py", CALC) == {"suma", "Calc", "Calc.doble"}


def test_replacing_a_function_loses_it():
    after = CALC.replace("def suma(a, b):\n    return a + b", "def resta(a, b):\n    return a - b")
    assert lost_definitions("calc.py", CALC, after) == ["suma"]


def test_adding_next_to_it_loses_nothing():
    after = CALC.replace(
        "def suma(a, b):\n    return a + b", "def suma(a, b):\n    return a + b\n\n\ndef resta(a, b):\n    return a - b"
    )
    assert lost_definitions("calc.py", CALC, after) == []


def test_a_lost_method_is_named_with_its_class():
    after = CALC.replace("    def doble(self, x):\n        return x * 2\n", "    pass\n")
    assert lost_definitions("calc.py", CALC, after) == ["Calc.doble"]


def test_typescript_and_rust_are_read_by_their_keywords():
    ts = "export function suma(a: number) {}\nexport const resta = (a: number) => a\nclass Calc {}\n"
    assert definitions("calc.ts", ts) == {"suma", "resta", "Calc"}
    assert definitions("lib.rs", "pub fn suma() {}\nstruct Calc;\nimpl Calc {}\n") >= {"suma", "Calc"}


def test_broken_python_still_gets_compared_by_keywords():
    broken = "def suma(a, b):\n    return (a + b\n"
    # Si un lado no compila, los dos se leen por palabras clave (sin calificar los métodos).
    assert lost_definitions("calc.py", CALC, broken) == ["Calc", "doble"]


def test_files_that_are_not_code_are_not_judged():
    assert lost_definitions("notas.md", "def suma\nclass X", "nada") == []


# --- Tampoco deja una función definida dos veces (Gemma, 23/10: suma quedó duplicada). ---

from daimon_host.agents.write_guard import duplicated_definitions  # noqa: E402

SUMA = "def suma(a, b):\n    return a + b\n\n\ndef doble(x):\n    return x * 2\n"


def test_repetir_una_función_que_ya_estaba_fuera_de_old_la_duplica():
    after = SUMA.replace(
        "def doble(x):\n    return x * 2", "def suma(a, b):\n    return a + b\n\n\ndef doble(x):\n    return x * 2"
    )
    assert duplicated_definitions("calc.py", SUMA, after) == ["suma"]


def test_un_setter_o_un_overload_no_cuentan_como_duplicado():
    before = "class C:\n    @property\n    def x(self):\n        return 1\n"
    after = before + "\n    @x.setter\n    def x(self, v):\n        pass\n"
    assert duplicated_definitions("c.py", before, after) == []


def test_un_duplicado_que_ya_estaba_no_es_culpa_de_este_cambio():
    before = SUMA + "\n\ndef suma(a, b):\n    return b + a\n"
    assert duplicated_definitions("calc.py", before, before + "\n\ndef resta(a, b):\n    return a - b\n") == []


def test_fuera_de_python_no_se_juzga():
    assert duplicated_definitions("a.ts", "function f() {}\n", "function f(): void;\nfunction f() {}\n") == []
