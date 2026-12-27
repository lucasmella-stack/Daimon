"""El paso en curso de cada tarea y los que ya hizo, en memoria, para mostrarlos mientras corre.

El paso en curso se pisa en cada paso. Los hechos se acumulan (`record`) y la consulta de la corrida
(`GET /runs/{id}`) suma las dos cosas a cada tarea. Al terminar, el ejecutor se lleva los pasos
(`take`) para guardarlos con el resultado, y de acá se borran.
"""

from __future__ import annotations

import threading
import time
from typing import Any

from ..agents.redact import redact

_lock = threading.Lock()
_steps: dict[str, tuple[str, float]] = {}
_done: dict[str, list[dict[str, Any]]] = {}
_thoughts: dict[str, str] = {}
_usage: dict[str, tuple[int, int | None]] = {}

#: Tope de pasos guardados por tarea y de texto de salidas en total: la corrida se consulta cada
#: 2 s y viaja entera. Pasado el tope de texto, los pasos siguen pero sin su salida.
MAX_STEPS = 150
MAX_OUTPUT_CHARS = 60_000
MAX_DETAIL_PAST_CAP = 80
#: Lo que se muestra de lo último que pensó: viaja en cada consulta, y lo que decide va al final.
MAX_THOUGHT_CHARS = 1200


def report(task_id: str, text: str) -> None:
    """Lo que la tarea está haciendo ahora."""
    text = redact(text)
    with _lock:
        _steps[task_id] = (text, time.time())


def think(task_id: str, text: str) -> None:
    """Lo último que el modelo pensó antes de su paso. Se pisa en cada paso y no se guarda.

    Va sin secretos, igual que los pasos: el modelo puede repetir una clave que leyó.
    """
    text = redact(text.strip())
    if not text:
        return
    if len(text) > MAX_THOUGHT_CHARS:
        text = "…" + text[-(MAX_THOUGHT_CHARS - 1) :]
    with _lock:
        # Sólo de una tarea en marcha: lo que se dice en castellano puede llegar con ella ya cerrada.
        if task_id in _steps:
            _thoughts[task_id] = text


def usage(task_id: str, used: int, window: int | None) -> None:
    """Cuánto de la ventana ocupó la última vuelta del modelo. Se pisa en cada vuelta.

    El Resumen del Editor lo mostraba recién al terminar la tarea: con una corrida de minutos en
    marcha decía «sin dato».
    """
    if used <= 0:
        return
    with _lock:
        if task_id in _steps:
            _usage[task_id] = (used, window if window and window > 0 else None)


def record(task_id: str, entry: dict[str, Any]) -> None:
    """Un paso que la tarea terminó (ver `step_text.trace_entry`).

    Se guarda sin secretos: de acá va a la base con el resultado y a la app en cada consulta.
    """
    entry = {key: redact(value) if isinstance(value, str) else value for key, value in entry.items()}
    with _lock:
        done = _done.setdefault(task_id, [])
        if len(done) >= MAX_STEPS:
            return
        spent = sum(len(str(step.get(key) or "")) for step in done for key in ("detail", "output", "old", "new"))
        if spent >= MAX_OUTPUT_CHARS:
            # Pasado el tope el paso queda con lo mínimo para leerse: qué hizo y sobre qué, cortado.
            entry = {key: value for key, value in entry.items() if key not in ("output", "old", "new")}
            if isinstance(entry.get("detail"), str):
                entry["detail"] = entry["detail"][:MAX_DETAIL_PAST_CAP]
        done.append(entry)


def steps(task_id: str) -> list[dict[str, Any]]:
    """Los pasos hechos hasta ahora (una copia)."""
    with _lock:
        return list(_done.get(task_id) or [])


def take(task_id: str) -> list[dict[str, Any]]:
    """Los pasos hechos, sacándolos de acá: es lo que se guarda con el resultado."""
    with _lock:
        return _done.pop(task_id, [])


def clear(task_id: str) -> None:
    with _lock:
        _steps.pop(task_id, None)
        _done.pop(task_id, None)
        _thoughts.pop(task_id, None)
        _usage.pop(task_id, None)


def get(task_id: str) -> dict[str, Any] | None:
    """`{"text", "since"}` (segundos de época) o None si la tarea no está corriendo.

    Si el modelo dejó dicho qué pensó antes de su último paso, va en `thought`.
    """
    with _lock:
        item = _steps.get(task_id)
        thought = _thoughts.get(task_id)
        used = _usage.get(task_id)
    if not item:
        return None
    progress: dict[str, Any] = {"text": item[0], "since": item[1]}
    if thought:
        progress["thought"] = thought
    if used:
        progress["context"] = {"used": used[0], "window": used[1]}
    return progress
