"""Bitácora de velocidad real de los turnos locales, para el vigía del traje.

Cada turno que terminó en un llama-server (el único que manda `timings`) agrega una línea a
`$DAIMON_RUN_DIR/velocidad.jsonl` (por defecto `<repo>/.daimon-runtime/run`):

    {"t": 1765700000.123, "model": "daimon-charla", "escribe_tps": 44.0, "n": 40}

El vigía lee las últimas líneas para comparar la velocidad real con la calibrada.

Reglas: sólo cuentan los turnos con al menos `_MINIMO_TOKENS` tokens escritos (los cortos
ensucian el promedio); al pasar ~1000 líneas el archivo se recorta a las últimas `_CONSERVAR`;
los valores no finitos no entran (JSON estricto); y nunca lanza:
un error de disco no puede romper un turno.
"""

from __future__ import annotations

import contextlib
import json
import logging
import math
import os
import tempfile
import time
from pathlib import Path

logger = logging.getLogger(__name__)

_MINIMO_TOKENS = 32
# Tope por tamaño: 80 KB son ~1000 líneas de ~80 bytes. Al pasarlo se recorta a _CONSERVAR.
# Con esa histéresis, después de recortar pasan ~200 turnos sin releer ni reescribir nada.
_BYTES_TOPE = 80_000
_CONSERVAR = 800

_RAIZ = Path(__file__).resolve().parents[3]


def ruta_por_defecto() -> Path:
    """`$DAIMON_RUN_DIR/velocidad.jsonl`, o la carpeta `run` del clon si no hay variable."""
    raw = os.environ.get("DAIMON_RUN_DIR", "").strip()
    carpeta = Path(raw).expanduser() if raw else _RAIZ / ".daimon-runtime" / "run"
    return carpeta / "velocidad.jsonl"


def registrar(model: str, timings: dict | None, ruta: Path | None = None) -> None:
    """Anota la velocidad de un turno completado. Sin `timings` útiles, no hace nada."""
    try:
        if not isinstance(timings, dict):
            return
        n = int(timings.get("predicted_n") or 0)
        tps = timings.get("predicted_per_second")
        if n < _MINIMO_TOKENS or not isinstance(tps, (int, float)):
            return
        if not math.isfinite(float(tps)):  # NaN o Infinity: JSON estricto no los admite
            return
        destino = ruta or ruta_por_defecto()
        linea = json.dumps(
            {"t": round(time.time(), 3), "model": model, "escribe_tps": round(float(tps), 2), "n": n},
            ensure_ascii=False,
        )
        destino.parent.mkdir(parents=True, exist_ok=True)
        # Un solo write con O_APPEND: dos turnos que terminan a la vez no se mezclan.
        fd = os.open(destino, os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o644)
        try:
            os.write(fd, (linea + "\n").encode("utf-8"))
        finally:
            os.close(fd)
        _rotar_si_hace_falta(destino)
    except Exception as exc:  # noqa: BLE001 - la bitácora nunca rompe un turno
        logger.debug("no se pudo anotar la velocidad del turno: %s", exc)


def _rotar_si_hace_falta(destino: Path) -> None:
    # Un stat por turno; sólo se reescribe al pasar el tope, no en cada registro.
    if destino.stat().st_size <= _BYTES_TOPE:
        return
    _reescribir_ultimas(destino)


def _reescribir_ultimas(destino: Path) -> None:
    """Deja las últimas `_CONSERVAR` líneas. El temporal es único (mkstemp) en la misma
    carpeta, así dos rotaciones a la vez no se pisan; `os.replace` lo pone en su lugar."""
    lineas = destino.read_text(encoding="utf-8").splitlines(keepends=True)
    fd, tmp = tempfile.mkstemp(dir=destino.parent, prefix=destino.name + ".", suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write("".join(lineas[-_CONSERVAR:]))
        os.replace(tmp, destino)
    except BaseException:
        with contextlib.suppress(OSError):
            os.unlink(tmp)
        raise
