"""Filesystem anchors shared across route modules.

`DAIMON_ROOT` must resolve to the repo root regardless of which module asks,
so it is computed once here instead of per-file (a nested route module would
count parents differently).
"""

from __future__ import annotations

import os
from pathlib import Path

# daimon_host/ -> host/ -> services/ -> repo root.
DAIMON_ROOT = Path(__file__).resolve().parents[3]
#: Lo de la instalación: configuración de los motores, registros, cachés y copias de trabajo.
DAIMON_RUNTIME = DAIMON_ROOT / ".daimon-runtime"

#: Cómo se escribe en las bases una ruta de la carpeta de datos. Es el nombre histórico de la
#: carpeta, y por eso lo guardado antes de separar los datos de la instalación sigue valiendo.
_DATA_URI_PREFIX = ".daimon-runtime"


def data_dir() -> Path:
    """Dónde viven los datos de la persona (chats, proyectos, bots, historial de agentes).

    `DAIMON_DATA_DIR` lo fija el lanzador (ver `datos.py`). Sin él —una prueba, un host a mano, una
    rama— es la carpeta de la instalación: lo de antes, y aislado de los datos de verdad.
    """
    raw = os.environ.get("DAIMON_DATA_DIR", "").strip()
    return Path(raw).expanduser() if raw else DAIMON_RUNTIME


def data_uri(path: Path) -> str:
    """Una ruta de la carpeta de datos, como se guarda en una base: no depende de dónde esté."""
    return (Path(_DATA_URI_PREFIX) / path.resolve().relative_to(data_dir().resolve())).as_posix()


def resolve_data_uri(uri: str) -> Path:
    """La ruta de verdad de algo guardado con `data_uri`. Una absoluta se respeta; otra relativa es
    del clon, como antes."""
    candidate = Path(uri)
    if candidate.is_absolute():
        return candidate.resolve()
    if candidate.parts[:1] == (_DATA_URI_PREFIX,):
        return (data_dir() / Path(*candidate.parts[1:])).resolve()
    return (DAIMON_ROOT / candidate).resolve()


def _knowledge_spore_dir() -> Path:
    """Resolve the directory holding the injectable `.spore` artifacts.

    Single source of truth for the injection side: `DAIMON_SPORES_DIR`, else
    ParasitCortex's knowledge-injection data dir. The auto-router loads from here
    and `/v1/spores/knowledge` reports it, so they can never disagree.
    """
    spore_dir = os.environ.get("DAIMON_SPORES_DIR")
    if spore_dir:
        return Path(spore_dir)
    pc = os.environ.get("DAIMON_PARASITCORTEX_ROOT")
    if not pc:
        raise ValueError(
            "DAIMON_PARASITCORTEX_ROOT environment variable is required. "
            "Set it to the path of your ParasitCortex installation."
        )
    return Path(pc) / "data" / "knowledge_injection"
