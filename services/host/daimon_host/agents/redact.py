"""Tapa los secretos de un texto que se va a guardar o a mostrar.

Los pasos de una tarea (el comando, su salida, lo que escribió en un archivo) van a la base y
viajan a la app; un `cat .env` dejaba la clave ahí para siempre. Esto no reemplaza cuidar qué se
corre: tapa lo que tiene forma de secreto o es el valor de uno del entorno del host. Un secreto
sin forma y que el host no conoce pasa igual.

Se tapa de menos antes que de más: un diff con `token = leer_token()` tapado no se puede leer, y
el paso existe para que la persona vea qué hizo el agente.
"""

from __future__ import annotations

import os
import re
import threading

from ..child_env import is_secret_name

#: Lo que queda en lugar del secreto.
HIDDEN = "«oculto»"

#: Un valor más corto que esto no se busca en el texto: taparía palabras comunes.
_MIN_ENV_VALUE = 8

#: Claves con formato propio: se reconocen solas, estén donde estén.
_KNOWN = re.compile(
    r"-----BEGIN [A-Z ]*PRIVATE KEY-----.*?-----END [A-Z ]*PRIVATE KEY-----"
    r"|\bsk-[A-Za-z0-9_-]{20,}"
    r"|\bgithub_pat_[A-Za-z0-9_]{20,}"
    r"|\bgh[pousr]_[A-Za-z0-9]{30,}"
    r"|\bglpat-[A-Za-z0-9_-]{20,}"
    r"|\bxox[abeoprs]-[A-Za-z0-9-]{10,}"
    r"|\b(?:AKIA|ASIA)[A-Z0-9]{16}\b"
    r"|\bAIza[A-Za-z0-9_-]{35,}"
    r"|\bhf_[A-Za-z0-9]{30,}"
    r"|\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}",
    re.DOTALL,
)

#: `Authorization: Bearer …` y `Basic …`: lo que sigue es la credencial.
_AUTH = re.compile(r"(?i)\b(bearer|basic)(\s+)[A-Za-z0-9._~+/=-]{12,}")

#: `https://usuario:clave@host`: se tapa la clave. Se busca desde `://` y no desde el esquema: con él
#: adelante, un texto largo sin espacios se volvía a leer entero desde cada punto.
_URL_PASSWORD = re.compile(r"(://[^\s/:@]+:)[^\s/@]+(@)")

#: `NOMBRE_API_KEY=valor`, `password: "valor"`, `x-api-key: valor`, en tres partes que se leen de
#: corrido (ver `_hide_assignments`). En un solo patrón, con el nombre abierto adelante, el tiempo
#: crecía con el cuadrado del largo: un base64 en la salida de un comando trababa el host (25/12).
_SECRET_WORD = re.compile(r"(?i)api[_-]?key|secret|token|password|passwd|credential")
_TO_VALUE = re.compile(r"[\w-]*+\s*+[:=]\s*+[\"']?+")
_REST_OF_NAME = re.compile(r"[\w-]*+")
_VALUE = re.compile(r"(?i)[A-Za-z0-9._~+/=@:-]*+")
_MIN_VALUE = 8


def _looks_like_data(value: str) -> bool:
    return any(char.isdigit() for char in value) and any(char.isalpha() for char in value)


def _hide_assignments(text: str) -> str:
    """Tapa los valores asignados a un nombre de secreto.

    El valor tiene que parecer un dato y no código: con letras y números mezclados, y sin un
    paréntesis o corchete detrás.
    """
    kept: list[str] = []
    copied = position = value_end = 0
    while word := _SECRET_WORD.search(text, position):
        lead = _TO_VALUE.match(text, word.end())
        if lead is None:
            position = _REST_OF_NAME.match(text, word.end()).end()  # type: ignore[union-attr]
            continue
        start = lead.end()
        # `token=token=…`: todos esos valores terminan en el mismo lugar, que se busca una vez.
        if start >= value_end:
            value_end = _VALUE.match(text, start).end()  # type: ignore[union-attr]
        if value_end - start < _MIN_VALUE or text.startswith(("(", "["), value_end):
            position = start
            continue
        if _looks_like_data(text[start:value_end]):
            kept += (text[copied:start], HIDDEN)
            copied = value_end
        position = value_end
    return "".join(kept) + text[copied:]


_lock = threading.Lock()
_environment: re.Pattern[str] | None | bool = False


def _environment_pattern() -> re.Pattern[str] | None:
    """Los valores de los secretos que el host tiene en su entorno, de mayor a menor."""
    global _environment
    with _lock:
        if _environment is False:
            values = {
                value for name, value in os.environ.items() if is_secret_name(name) and len(value) >= _MIN_ENV_VALUE
            }
            ordered = sorted(values, key=len, reverse=True)
            _environment = re.compile("|".join(re.escape(value) for value in ordered)) if ordered else None
        return _environment  # type: ignore[return-value]


def forget_environment() -> None:
    """Vuelve a leer el entorno la próxima vez (lo usan los tests)."""
    global _environment
    with _lock:
        _environment = False


def redact(text: str) -> str:
    """El texto con los secretos tapados. Lo que no es un secreto queda igual."""
    if not text:
        return text
    known_values = _environment_pattern()
    if known_values is not None:
        text = known_values.sub(HIDDEN, text)
    text = _KNOWN.sub(HIDDEN, text)
    text = _AUTH.sub(lambda match: f"{match.group(1)}{match.group(2)}{HIDDEN}", text)
    text = _URL_PASSWORD.sub(lambda match: f"{match.group(1)}{HIDDEN}{match.group(2)}", text)
    return _hide_assignments(text)
