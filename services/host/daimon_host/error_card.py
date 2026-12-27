"""La tarjeta del error: lo que importa de una captura con un error, sacado sin modelo (12/11/2026).

El texto que copia el OCR de una terminal trae el error mezclado con adornos, código y el prompt.
Un modelo chico (Gemma E2B charlando, Mellum programando) lo encuentra mejor si se lo dan arriba y
en limpio: qué se corrió, qué error, dónde (archivo:línea), qué prueba falla y el resumen. Todo
sale con expresiones regulares, así que nunca inventa: si no reconoce nada, no hay tarjeta.

Se usa con texto largo (una pantalla entera): `trim_around_errors` deja sólo las líneas
alrededor del error, porque la tarjeta ya dijo lo esencial. Medido el 12/11 con Gemma E2B: en una
pantalla larga leyó 412 tokens en vez de 821 (5,8 s contra 8,7) y acertó igual; en capturas cortas
la tarjeta no cambiaba la respuesta y sumaba 100 tokens, así que ahí no va (`vision_captioner.py`).
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field

#: Más que esto de texto copiado, con tarjeta, se recorta alrededor del error.
LONG_TEXT_CHARS = 1500
#: Líneas de contexto a cada lado de una línea con error o con lugar.
CONTEXT_LINES = 3
_MAX_ERRORS = 4
_MAX_PLACES = 6

# `$ cmd`, `user@host:~/dir$ cmd`, `PS C:\dir> cmd`. Un `>` suelto no: pytest marca así la línea que
# falló (`>       resp = ...`), y sin el `$` en la captura se tomaba por el comando (/optimus, 12/11).
_COMMAND = re.compile(r"^(?:[\w.-]+@[\w.-]+:[^$#\s]*[$#]|\$|PS [^>]*>)\s+(\S.*)$")
# pytest marca con `E` la línea del error; rust y tsc, con `error`; Python, con `AlgoError:`.
_PYTEST_E = re.compile(r"^E\s+(\S.*)$")
_ERROR_WORD = re.compile(r"\berror(?:\[\w+\])?(?:\s+TS\d+)?:\s*(\S.*)$", re.IGNORECASE)
_EXCEPTION = re.compile(r"^(?:[\w.]+\.)?([A-Z]\w*(?:Error|Exception))(?::\s*(.*))?$")
_OTHER_ERRORS = re.compile(r"(npm ERR!.*|fatal: .*|panicked at .*|Uncaught \w+.*)")
# `vault.py:42`, `src/a.ts:48:17`, `--> src/cola.rs:27:20`, `File "x.py", line 3`, `(x.ts(12,5)`.
# Lo que viene después de una `/` no cuenta: así `https://api.algo.com:443` no es un lugar.
_PLACE = re.compile(r"(?<![\w/.:-])((?:[\w.-]+/)*[\w.-]+\.[A-Za-z]{1,5}):(\d+)(?::(\d+))?")
_PY_PLACE = re.compile(r'File "([^"]+)", line (\d+)')
_TSC_PAREN = re.compile(r"((?:[\w.-]+/)*[\w.-]+\.[A-Za-z]{1,5})\((\d+),(\d+)\)")
_FAILED_TEST = re.compile(r"^FAILED\s+(\S+)")
_SUMMARY = re.compile(
    r"(\d+ (?:failed|passed|errors?|skipped)\b.*|Found \d+ errors?.*|could not compile .*|"
    r"Tests?:\s+\d+ failed.*|\d+ problems? \(.*)",
    re.IGNORECASE,
)
# La etiqueta de rust debajo de `^^^^`: «expected `u32`, found `usize`».
_RUST_LABEL = re.compile(r"\^{2,}\s+(\S.*)$")


@dataclass
class ErrorCard:
    """Lo que se sacó del texto; vacía si no había ningún error reconocible."""

    command: str = ""
    errors: list[str] = field(default_factory=list)
    places: list[str] = field(default_factory=list)
    failed_tests: list[str] = field(default_factory=list)
    summary: str = ""

    def __bool__(self) -> bool:
        return bool(self.errors or self.failed_tests)

    def render(self) -> str:
        lines = ["Tarjeta del error (sacada del texto copiado):"]
        if self.command:
            lines.append(f"- comando: {self.command}")
        lines += [f"- error: {error}" for error in self.errors]
        if self.places:
            lines.append(f"- dónde: {', '.join(self.places)}")
        if self.failed_tests:
            lines.append(f"- prueba que falla: {', '.join(self.failed_tests)}")
        if self.summary:
            lines.append(f"- resumen: {self.summary}")
        return "\n".join(lines)


def _add(items: list[str], value: str, limit: int, *, exact: bool = False) -> None:
    """Suma sin repetir. Un error que contiene a otro ya anotado lo reemplaza: es el más específico.

    `exact` para nombres (las pruebas): `test_send_mail` y `test_send_mail_logs_access` son dos.
    """
    value = value.strip().rstrip(".")
    if not value:
        return
    if exact:
        if value not in items and len(items) < limit:
            items.append(value)
        return
    for i, item in enumerate(items):
        if value in item:
            return
        if item in value:
            items[i] = value
            return
    if len(items) < limit:
        items.append(value)


def _places(line: str) -> list[str]:
    found = [f"{path}:{num}" for path, num in _PY_PLACE.findall(line)]
    found += [f"{path}:{num}" for path, num, _col in _TSC_PAREN.findall(line)]
    found += [f"{path}:{num}" for path, num, _col in _PLACE.findall(line)]
    return found


def error_card(text: str) -> ErrorCard:
    """La tarjeta del texto copiado de una captura."""
    card = ErrorCard()
    for raw in text.splitlines():
        line = raw.strip().lstrip("|").strip()
        if not line:
            continue
        if not card.command and (match := _COMMAND.match(line)):
            card.command = match.group(1)
            continue
        if match := _FAILED_TEST.match(line):
            _add(card.failed_tests, match.group(1), _MAX_ERRORS, exact=True)
            continue
        for place in _places(line):
            if place not in card.places and len(card.places) < _MAX_PLACES:
                card.places.append(place)
        if not card.summary and (match := _SUMMARY.search(line)):
            card.summary = match.group(1)
            continue
        if match := _PYTEST_E.match(raw.strip()):
            _add(card.errors, match.group(1), _MAX_ERRORS)
        elif match := _ERROR_WORD.search(line):
            _add(card.errors, match.group(0), _MAX_ERRORS)
        elif (match := _EXCEPTION.match(line)) and not _places(line):
            _add(card.errors, line, _MAX_ERRORS)
        elif match := _OTHER_ERRORS.search(line):
            _add(card.errors, match.group(1), _MAX_ERRORS)
        elif card.errors and "(" not in card.errors[-1] and (match := _RUST_LABEL.search(line)):
            # La explicación va pegada a su error, una sola vez.
            card.errors[-1] = f"{card.errors[-1]} ({match.group(1)})"
    return card


def trim_around_errors(text: str, *, context: int = CONTEXT_LINES) -> tuple[str, int]:
    """Las líneas alrededor de cada error o lugar, con «…» donde se cortó; y cuántas líneas se sacaron."""
    lines = text.splitlines()
    marked = [
        i
        for i, line in enumerate(lines)
        if _places(line)
        or _PYTEST_E.match(line.strip())
        or _ERROR_WORD.search(line)
        or _FAILED_TEST.match(line)
        or _SUMMARY.search(line)
        or _OTHER_ERRORS.search(line)
    ]
    if not marked:
        return text, 0
    keep = sorted({j for i in marked for j in range(max(0, i - context), min(len(lines), i + context + 1))})
    out: list[str] = []
    previous = -1
    for j in keep:
        if j != previous + 1:
            out.append("…")
        out.append(lines[j])
        previous = j
    if previous != len(lines) - 1:
        out.append("…")
    return "\n".join(out), len(lines) - len(keep)
