"""Que ningún cambio del agente borre en silencio una función o clase que ya estaba.

Medido con Gemma 4 local y la tarea "agregá a calc.py una función resta": 5 de 5
veces usó `def suma` como ancla de `file_edit` y puso en `new` sólo la función nueva,
o reescribió el archivo con `file_write` sin lo que había. `suma` desaparecía, las
pruebas a veces ni la cubrían, y el cierre decía "listo".

Antes de escribir se comparan las definiciones del archivo antes y después: si falta
alguna, el cambio no se escribe y el error explica cómo agregar sin borrar. Borrar o
renombrar a propósito sigue siendo posible, pero hay que decirlo (el argumento
`borrar` de las tools): lo que se pierde tiene que ser una decisión, no un descuido.

Python se lee con `ast` (con los métodos calificados por su clase); los demás
lenguajes de código, por sus palabras clave. Lo que no es código no se juzga.
"""

from __future__ import annotations

import ast
import re
from pathlib import PurePath

_KEYWORD_SUFFIXES = frozenset(
    {
        ".py",
        ".pyi",
        ".js",
        ".jsx",
        ".mjs",
        ".cjs",
        ".ts",
        ".tsx",
        ".rs",
        ".go",
        ".java",
        ".kt",
        ".swift",
        ".rb",
        ".php",
        ".c",
        ".h",
        ".cc",
        ".cpp",
        ".hpp",
        ".cs",
    }
)
_KEYWORD_DEFINITION = re.compile(
    r"^[ \t]*(?:export[ \t]+)?(?:default[ \t]+)?(?:pub(?:\([^)]*\))?[ \t]+)?(?:async[ \t]+)?"
    r"(?:def|function\*?|class|fn|func|interface|struct|enum|trait|type)[ \t]+([A-Za-z_]\w*)",
    re.MULTILINE,
)
_ARROW_FUNCTION = re.compile(
    r"^[ \t]*(?:export[ \t]+)?(?:const|let|var)[ \t]+([A-Za-z_]\w*)[ \t]*(?::[^=\n]+)?=[ \t]*(?:async[ \t]*)?"
    r"(?:\([^)\n]*\)|[A-Za-z_]\w*)[ \t]*(?::[^=\n]+)?=>",
    re.MULTILINE,
)


def definitions(name: str, text: str) -> set[str]:
    """Las funciones y clases que define `text`; vacío si no es código que se sepa leer."""
    suffix = PurePath(name).suffix.lower()
    if suffix not in _KEYWORD_SUFFIXES:
        return set()
    if suffix in {".py", ".pyi"}:
        found = _python_definitions(text)
        if found is not None:
            return found
    return _keyword_definitions(text)


def lost_definitions(name: str, before: str, after: str) -> list[str]:
    """Lo que estaba definido en `before` y ya no en `after`, en el orden en que aparecía."""
    suffix = PurePath(name).suffix.lower()
    if suffix not in _KEYWORD_SUFFIXES:
        return []
    if suffix in {".py", ".pyi"}:
        old, new = _python_definitions(before), _python_definitions(after)
        # Si un lado no compila, los dos se leen igual: mezclar nombres calificados
        # con nombres sueltos daría pérdidas que no son.
        if old is not None and new is not None:
            return sorted(old - new, key=_order(before))
    old, new = _keyword_definitions(before), _keyword_definitions(after)
    return sorted(old - new, key=_order(before))


def duplicated_definitions(name: str, before: str, after: str) -> list[str]:
    """Las funciones o clases que este cambio deja definidas más de una vez (sólo Python).

    Visto con Gemma (23/10): para agregar `resta` reemplazó `doble` por "suma + doble +
    resta", con una `suma` que ya estaba fuera de `old`. Python no se queja (la segunda
    pisa a la primera) y nada lo avisaba. Las repeticiones con decorador (`@x.setter`,
    `@overload`) son legítimas y no cuentan; un duplicado que ya estaba antes, tampoco.
    """
    if PurePath(name).suffix.lower() not in {".py", ".pyi"}:
        return []
    old, new = _undecorated_counts(before), _undecorated_counts(after)
    if old is None or new is None:
        return []
    return [item for item, count in new.items() if count > 1 and count > old.get(item, 0)]


def duplicate_refusal(path: str, duplicated: list[str]) -> str:
    """El error para el modelo cuando el cambio duplica definiciones."""
    names = ", ".join(f"`{item}`" for item in duplicated)
    return (
        f"este cambio dejaría {names} definida(s) dos veces en {path}; no se escribió nada. Seguramente `new` "
        "repite código que ya estaba fuera de `old`: poné en `new` sólo el texto de `old` más lo nuevo, o usá "
        "`old` vacío para agregar al final."
    )


def _undecorated_counts(text: str) -> dict[str, int] | None:
    try:
        tree = ast.parse(text)
    except (SyntaxError, ValueError):
        return None
    counts: dict[str, int] = {}

    def visit(body: list[ast.stmt], prefix: str) -> None:
        for node in body:
            if isinstance(node, ast.FunctionDef | ast.AsyncFunctionDef | ast.ClassDef):
                if not node.decorator_list:
                    key = f"{prefix}{node.name}"
                    counts[key] = counts.get(key, 0) + 1
                if isinstance(node, ast.ClassDef) and not prefix:
                    visit(node.body, f"{node.name}.")

    visit(tree.body, "")
    return counts


def refusal(path: str, lost: list[str]) -> str:
    """El error para el modelo: qué borraría el cambio y cómo hacerlo sin borrar."""
    names = ", ".join(f"`{item}`" for item in lost)
    listed = ", ".join(f'"{item}"' for item in lost)
    return (
        f"este cambio borraría {names} de {path}, que ya estaba(n); no se escribió nada. "
        "Si querías AGREGAR código, dejá en `new` (o en `content`) también lo que ya estaba: por ejemplo, "
        "`new` = el texto de `old` seguido de lo nuevo. Si la tarea pide borrarlo o renombrarlo, repetí la "
        f"llamada con `borrar` = [{listed}]."
    )


def _python_definitions(text: str) -> set[str] | None:
    try:
        tree = ast.parse(text)
    except (SyntaxError, ValueError):
        return None
    found: set[str] = set()
    for node in tree.body:
        if isinstance(node, ast.FunctionDef | ast.AsyncFunctionDef):
            found.add(node.name)
        elif isinstance(node, ast.ClassDef):
            found.add(node.name)
            found.update(
                f"{node.name}.{child.name}"
                for child in node.body
                if isinstance(child, ast.FunctionDef | ast.AsyncFunctionDef | ast.ClassDef)
            )
    return found


def _keyword_definitions(text: str) -> set[str]:
    return {match.group(1) for pattern in (_KEYWORD_DEFINITION, _ARROW_FUNCTION) for match in pattern.finditer(text)}


def _order(text: str):
    def position(item: str) -> int:
        found = re.search(rf"\b{re.escape(item.rsplit('.', 1)[-1])}\b", text)
        return found.start() if found else len(text)

    return position
