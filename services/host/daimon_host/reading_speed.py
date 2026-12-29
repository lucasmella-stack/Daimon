"""Qué tan rápido lee el motor local, para decidir si el kernel entra en cada turno.

El kernel son unos 3.700 tokens al frente del pedido. Con placa se leen en segundos y una sola vez:
llama-server reusa ese prefijo. Sólo con el procesador, la primera respuesta tardaba 2 min 15 (Gemma 4
E4B a 31 tokens por segundo) contra 14 s sin él, medido el 28/12/2026. Con un motor lento el turno va
sin el kernel y conserva lo demás: el módulo que toca la pregunta, la memoria y las herramientas.

Manda lo medido: cada respuesta de llama-server dice a cuánto leyó, y las últimas lecturas largas quedan
en `$DAIMON_RUN_DIR/lectura.json`. Mientras no haya ninguna decide la placa. La respuesta vale mientras el
host está prendido: cambiarla a mitad de una charla mueve el prefijo y el motor relee todo.
"""

from __future__ import annotations

import contextlib
import json
import logging
import math
import os
import tempfile
from pathlib import Path
from typing import Any

from . import traje_velocidad
from .hardware import _detect_gpu
from .procesos import swap

logger = logging.getLogger(__name__)

#: Desde acá el kernel entra: son 37 s la primera vez. Medido con lecturas de más de 4.000 tokens: 31 a 59
#: sólo con procesador, 125 con Gemma repartido en una placa de 4 GB y 580 con la charla del núcleo ahí.
FAST_TPS = 100.0
#: Con menos, un modelo de los que recomienda el catálogo queda casi todo en el procesador.
CARD_GB = 4.0
#: Lo que se supone mientras no haya lecturas: lo más lento de lo medido, con placa y sin ella.
_WITH_CARD, _WITHOUT_CARD = 125.0, 31.0
#: Una lectura corta no dice cuánto tarda el kernel: en procesador, el mismo modelo leyó 660 tokens a 197
#: por segundo y 4.541 a 59.
_MIN_TOKENS = 2000
#: Decide la mejor de las últimas: con la máquina ocupada se lee más lento, nunca más rápido.
_KEEP = 3

_decided: dict[str, bool] = {}


def speeds_file() -> Path:
    return traje_velocidad.ruta_por_defecto().with_name("lectura.json")


def _card_gb() -> float:
    return _detect_gpu()[1]


def _speeds() -> dict[str, list[float]]:
    try:
        data = json.loads(speeds_file().read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    if not isinstance(data, dict):
        return {}
    return {
        model: [float(tps) for tps in readings if isinstance(tps, int | float)]
        for model, readings in data.items()
        if isinstance(readings, list)
    }


def note(model: str, timings: Any) -> None:
    """Anota a cuánto leyó este turno. Sin `timings` (la nube) no hace nada, y nunca lanza."""
    try:
        if not isinstance(timings, dict):
            return
        tps = float(timings.get("prompt_per_second") or 0)
        if int(timings.get("prompt_n") or 0) < _MIN_TOKENS or not math.isfinite(tps) or tps <= 0:
            return
        speeds = _speeds()
        speeds[model] = [*speeds.get(model, []), round(tps, 1)][-_KEEP:]
        path = speeds_file()
        path.parent.mkdir(parents=True, exist_ok=True)
        fd, tmp = tempfile.mkstemp(dir=path.parent, prefix=path.name + ".", suffix=".tmp")
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as out:
                json.dump(speeds, out)
            swap(tmp, path)
        except BaseException:
            with contextlib.suppress(OSError):
                os.unlink(tmp)
            raise
    except Exception as exc:  # noqa: BLE001 — medir nunca rompe un turno
        logger.debug("no se pudo anotar la velocidad de lectura: %s", exc)


def tps(model: str) -> float:
    """A cuántos tokens por segundo lee `model`: lo medido o, si no hay nada, lo que da la placa."""
    readings = _speeds().get(model)
    if readings:
        return max(readings)
    return _WITH_CARD if _card_gb() >= CARD_GB else _WITHOUT_CARD


def reads_fast(model: str) -> bool:
    """Si `model` lee tan rápido como para que cada turno local lleve el kernel."""
    if model not in _decided:
        _decided[model] = tps(model) >= FAST_TPS
        if not _decided[model]:
            logger.warning("«%s» lee despacio en este equipo: los turnos van sin el kernel", model)
    return _decided[model]


def forget() -> None:
    """Vuelve a decidir, como al prender el host."""
    _decided.clear()
