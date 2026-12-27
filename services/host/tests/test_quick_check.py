"""El chequeo de sintaxis apenas se escribe un archivo (idea de `aider/linter.py`)."""

from __future__ import annotations

from daimon_host.agents.quick_check import syntax_problem


def test_valid_python_has_no_problem():
    assert syntax_problem("a.py", "def f():\n    return 1\n") is None


def test_broken_python_says_the_line_and_shows_it():
    problem = syntax_problem("a.py", "def f():\n    return (1\n\nx = 2\n")
    assert problem is not None
    assert "línea 2" in problem
    assert "2:     return (1" in problem


def test_broken_json_says_the_line():
    problem = syntax_problem("datos.json", '{\n  "a": 1,\n  "b": \n}\n')
    assert problem is not None and "línea 4" in problem


def test_broken_toml_is_caught():
    assert syntax_problem("pyproject.toml", "[tool\nx = 1\n") is not None


def test_files_it_does_not_know_are_not_judged():
    assert syntax_problem("notas.md", "def (((") is None
    assert syntax_problem("app.ts", "const = ;") is None


def test_it_never_runs_the_code():
    # `compile` no ejecuta: un archivo que haría algo al importarse sólo se lee.
    assert syntax_problem("a.py", "raise SystemExit('esto no corre')\n") is None
