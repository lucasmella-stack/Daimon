# Idea de Aider (Apache-2.0) — original: aider/linter.py (lint_python_compile y el contexto del error)
"""El chequeo de sintaxis apenas el agente escribe un archivo.

Un modelo chico deja un paréntesis abierto y sigue como si nada: el error aparece
tres pasos después, en una prueba que falla por otra cosa (o nunca, si no corre
pruebas). Aider lintea después de cada edición y le devuelve el error al modelo;
acá se hace lo mismo con lo que trae la biblioteca estándar, sin dependencias ni
procesos: `compile` para Python (compila, no ejecuta), `json` y `tomllib`.

Lo que no se conoce no se juzga: TypeScript, Rust y el resto los verifica el
agente corriendo sus pruebas.
"""

from __future__ import annotations

import json
import tomllib
import warnings
from pathlib import PurePath

_CONTEXT_LINES = 2


def syntax_problem(name: str, text: str) -> str | None:
    """Qué tiene mal la sintaxis de `text`, con la línea a la vista, o None si está bien o no se sabe."""
    suffix = PurePath(name).suffix.lower()
    line: int | None = None
    if suffix == ".py":
        try:
            with warnings.catch_warnings():
                # Un `"\d"` es un aviso, no un error: no se le reporta al modelo.
                warnings.simplefilter("ignore")
                compile(text, name, "exec", dont_inherit=True)
            return None
        except SyntaxError as exc:  # IndentationError y TabError incluidos
            line, detail = exc.lineno, exc.msg
        except ValueError as exc:  # bytes nulos en el fuente
            detail = str(exc)
    elif suffix == ".json":
        try:
            json.loads(text)
            return None
        except json.JSONDecodeError as exc:
            line, detail = exc.lineno, exc.msg
    elif suffix == ".toml":
        try:
            tomllib.loads(text)
            return None
        except tomllib.TOMLDecodeError as exc:
            detail = str(exc)
            line = getattr(exc, "lineno", None)
    else:
        return None
    if line is None:
        return detail
    return f"línea {line}: {detail}\n{_around(text, line)}"


def _around(text: str, line: int) -> str:
    lines = text.splitlines()
    start, end = max(1, line - _CONTEXT_LINES), min(len(lines), line + _CONTEXT_LINES)
    return "\n".join(f"{number}: {lines[number - 1]}" for number in range(start, end + 1))
