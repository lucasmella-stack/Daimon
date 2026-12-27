# Adapted from Cline (Apache-2.0) — original: sdk/packages/core/src/extensions/context/basic-compaction.ts,
# sdk/packages/shared/src/llms/tokens.ts (estimador) y la recuperación por overflow de compaction.ts
"""Que la conversación del agente entre en la ventana del modelo.

El llama-server local tiene 16384 tokens de ventana, y cada resultado de herramienta
puede traer hasta 8000 caracteres: con cinco lecturas grandes la corrida moría con
`400 exceed_context_size_error`. Lo que se recorta son los resultados VIEJOS de las
herramientas, los primeros que se leyeron, que el modelo ya usó: se reemplazan por
una nota que dice qué eran y que se pueden volver a pedir. La persona del agente,
la tarea y lo último que pasó quedan enteros.

Lo que el modelo ESCRIBIÓ también ocupa ventana: cada `file_write` deja el archivo entero
en los argumentos de su llamada, y un archivo de pruebas reescrito cinco veces son cinco
copias. En las corridas del banco que murieron por la ventana (10/11) eso era el 78–84 %
de la conversación, con los resultados ya recortados. Esos argumentos viejos también se
reemplazan por una nota: el archivo está en disco y se puede volver a leer.

Es la compactación "básica" de Cline (sin pedirle un resumen al modelo): no gasta
una generación, y en una máquina con un solo modelo local eso importa. El estimador
es el suyo, conservador: tres caracteres por token y una imagen como 1600.
"""

from __future__ import annotations

import json
import re
from typing import Any

CHARS_PER_TOKEN = 3
IMAGE_TOKENS = 1_600
_MESSAGE_OVERHEAD = 4
#: Cuántos mensajes del final no se recortan en la primera pasada.
KEEP_RECENT = 4
_STUB_FLOOR = 300
#: Cómo empieza toda nota de recorte; quien ejecuta herramientas la usa para no escribirla en un archivo.
TRIMMED = "[Daimon recortó"
#: Un argumento más corto que esto (un comando, una ruta) no se recorta: no libera nada.
_ARGUMENT_FLOOR = 400
#: De un mensaje viejo y largo del modelo queda el arranque (qué estaba haciendo); el resto se va.
_TEXT_FLOOR = 1_200
_TEXT_HEAD = 400

_OVERFLOW_MARKS = (
    "exceed_context_size_error",
    "exceeds the available context size",
    "context_length_exceeded",
    "maximum context length",
    "context window",
    "too many tokens",
)
_N_CTX = re.compile(r'"n_ctx"\s*:\s*(\d+)')


def estimate_tokens(messages: list[dict[str, Any]]) -> int:
    """Cuántos tokens ocupa la conversación, por lo alto."""
    return sum(_message_tokens(message) for message in messages)


def _message_tokens(message: dict[str, Any]) -> int:
    content = message.get("content")
    tokens = _MESSAGE_OVERHEAD
    if isinstance(content, str):
        tokens += len(content) // CHARS_PER_TOKEN
    elif isinstance(content, list):
        for part in content:
            if isinstance(part, dict) and part.get("type") == "image_url":
                tokens += IMAGE_TOKENS
            elif isinstance(part, dict):
                tokens += len(str(part.get("text") or "")) // CHARS_PER_TOKEN
    if message.get("tool_calls"):
        tokens += len(json.dumps(message["tool_calls"], ensure_ascii=False)) // CHARS_PER_TOKEN
    if isinstance(message.get("reasoning_content"), str):
        tokens += len(message["reasoning_content"]) // CHARS_PER_TOKEN
    return tokens


def fit(messages: list[dict[str, Any]], budget: int) -> int:
    """Recorta en el lugar los resultados viejos de herramientas hasta que la conversación entre.

    Lo primero que se va es lo que ya no sirve: las versiones viejas de un archivo que el
    modelo volvió a escribir entero. Después los resultados más viejos, sin tocar los últimos
    `KEEP_RECENT` mensajes, y lo que el modelo escribió en llamadas viejas (está en disco) o
    dejó como texto largo en el chat (código pegado en vez de escrito: queda sólo el arranque).
    Si no alcanza, lo reciente: primero lo escrito, menos la última llamada (es lo que está
    mirando), y al final los resultados, menos el último: una salida de pruebas no se
    recupera sin volver a correrlas. Nunca toca la persona (`system`), la tarea
    (el primer `user`) ni la forma de la conversación: cada `tool_call` sigue con su
    resultado, como exige el protocolo. Si con eso no alcanza, se va el pensamiento viejo
    que el agente venía guardando (`reasoning_content`), nunca el de los últimos mensajes:
    es lo último que se toca porque es el resumen de lo que el modelo ya entendió.

    Returns:
        Cuántos resultados y llamadas recortó (0 si ya entraba). Puede no alcanzar: quien
        llama compara `estimate_tokens` con su presupuesto.
    """
    if estimate_tokens(messages) <= budget:
        return 0
    tools = [index for index, message in enumerate(messages) if message.get("role") == "tool"]
    recent = set(range(len(messages) - KEEP_RECENT, len(messages)))
    last_result = tools[-1] if tools else None
    calls = [(index, call) for index, message in enumerate(messages) for call in message.get("tool_calls") or []]
    last_calls = calls[-1][0] if calls else None
    rewritten = _rewritten(calls)
    trimmed = 0
    passes: tuple[tuple[Any, list[Any]], ...] = (
        (_trim_call, [call for _index, call in calls if id(call) in rewritten]),
        (_trim, [messages[index] for index in tools if index not in recent]),
        (_trim_call, [call for index, call in calls if index not in recent]),
        (_trim_text, [m for index, m in enumerate(messages) if m.get("role") == "assistant" and index not in recent]),
        (_trim_call, [call for index, call in calls if index != last_calls]),
        (_trim, [messages[index] for index in tools if index != last_result]),
    )
    for trim, candidates in passes:
        for candidate in candidates:
            if estimate_tokens(messages) <= budget:
                return trimmed
            if trim(candidate):
                trimmed += 1
    for index, message in enumerate(messages):
        if estimate_tokens(messages) <= budget:
            break
        if index not in recent:
            message.pop("reasoning_content", None)
    return trimmed


def _call_arguments(call: dict[str, Any]) -> dict[str, Any] | None:
    """Los argumentos de una llamada como objeto; None si no se pueden leer (no se adivina)."""
    function = call.get("function")
    raw = function.get("arguments") if isinstance(function, dict) else None
    if isinstance(raw, str):
        try:
            raw = json.loads(raw)
        except ValueError:
            return None
    return raw if isinstance(raw, dict) else None


def _rewritten(calls: list[tuple[int, dict[str, Any]]]) -> set[int]:
    """Las llamadas (por `id()`) que tocaron un archivo que después se volvió a escribir entero."""
    superseded: set[int] = set()
    written_later: set[str] = set()
    for _index, call in reversed(calls):
        arguments = _call_arguments(call) or {}
        path = arguments.get("path")
        if not isinstance(path, str):
            continue
        if path in written_later:
            superseded.add(id(call))
        if isinstance(arguments.get("content"), str):
            written_later.add(path)
    return superseded


def _trim_call(call: dict[str, Any]) -> bool:
    """Reemplaza por una nota lo largo que el modelo escribió en una llamada vieja; la ruta queda."""
    arguments = _call_arguments(call)
    if arguments is None:
        return False
    changed = False
    for key, value in arguments.items():
        # Una nota de recorte nunca llega al piso, así que no se vuelve a recortar.
        if key == "path" or not isinstance(value, str) or len(value) <= _ARGUMENT_FLOOR:
            continue
        arguments[key] = (
            f"{TRIMMED} {len(value)} caracteres que escribiste acá, para que la conversación entre en la "
            "ventana del modelo. El archivo quedó en disco: leelo si lo necesitás.]"
        )
        changed = True
    if changed:
        function = call["function"]
        function["arguments"] = (
            json.dumps(arguments, ensure_ascii=False) if isinstance(function.get("arguments"), str) else arguments
        )
    return changed


def _trim_text(message: dict[str, Any]) -> bool:
    """Deja el arranque de un mensaje viejo y largo del modelo y una nota de cuánto se fue."""
    content = message.get("content")
    if not isinstance(content, str) or len(content) <= _TEXT_FLOOR:  # ya recortado queda bajo el piso
        return False
    message["content"] = (
        f"{content[:_TEXT_HEAD]}\n{TRIMMED} {len(content) - _TEXT_HEAD} caracteres de este mensaje viejo para que la "
        "conversación entre en la ventana del modelo. Lo que no esté escrito en un archivo, no quedó.]"
    )
    return True


def _trim(message: dict[str, Any]) -> bool:
    content = message.get("content")
    if not isinstance(content, str) or len(content) <= _STUB_FLOOR or content.startswith(TRIMMED):
        return False
    name = message.get("name") or "una herramienta"
    message["content"] = (
        f"[Daimon recortó este resultado viejo de `{name}` ({len(content)} caracteres) para que la "
        "conversación entre en la ventana del modelo. Si todavía lo necesitás, pedilo de nuevo.]"
    )
    return True


def overflow_window(status: int, body: str) -> int | None:
    """Si el error es por pasarse de la ventana: su tamaño (0 si el proveedor no lo dice). Si no, None."""
    if status != 400 or not any(mark in body.lower() for mark in _OVERFLOW_MARKS):
        return None
    found = _N_CTX.search(body)
    return int(found.group(1)) if found else 0
