"""El tope de memoria de lo que corre el agente.

El agente corre código que escribió un modelo: sus pruebas, sus scripts. El 10/11/2026 una prueba
ejecutó un analizador que no avanzaba ante un carácter suelto y agregaba tokens para siempre:
16 GB en dos minutos, el swap lleno y la notebook congelada. El plazo por comando no alcanza para
eso (180 s es mucho más de lo que tarda en llenarse la memoria).

Acá se mide lo que ocupa el comando con todos sus descendientes (pytest, vitest y sus workers son
procesos hijos), varias veces por segundo: en Linux leyendo `/proc`, en Windows con `psutil`. Quien lo
lanzó espera con `wait_until_over` y, si vuelve, mata el árbol y le explica al modelo qué pasó. En otro
sistema no se mide y el comando corre como antes.

Se cuenta la memoria residente (RSS), que es la que deja sin aire a la máquina. Lo compartido
entre procesos se cuenta más de una vez: el error es para el lado seguro.
"""

from __future__ import annotations

import asyncio
import contextlib
import os
import sys
from collections.abc import Mapping
from pathlib import Path

from ..procesos import is_windows

#: Lo que puede ocupar un comando del agente con sus hijos. Una suite real (vitest con jsdom,
#: pytest con FastAPI) anda por los cientos de MB; 4 GB no molesta al trabajo y no tumba una
#: máquina de 8 GB o más.
DEFAULT_LIMIT_MB = 4096
LIMIT_ENV = "DAIMON_AGENT_MEMORY_MB"
#: Cada cuánto se mide. Un bucle desbocado suma cientos de MB por segundo: medio segundo es tarde.
POLL_INTERVAL_S = 0.25
_OFF = frozenset({"0", "off", "no", "false"})
_PROC = Path("/proc")
_PAGE = os.sysconf("SC_PAGE_SIZE") if hasattr(os, "sysconf") else 4096


def limit_mb_from_env(env: Mapping[str, str] | None = None) -> int | None:
    """El tope en MB según `DAIMON_AGENT_MEMORY_MB`; None si se apagó a propósito.

    Sólo `0`, `off`, `no` o `false` lo apagan. Un valor que no se entiende deja el tope por
    defecto: un error de tipeo no puede dejar a la máquina sin protección.
    """
    raw = (os.environ if env is None else env).get(LIMIT_ENV, "").strip().lower()
    if raw in _OFF:
        return None
    return int(raw) if raw.isdigit() and int(raw) > 0 else DEFAULT_LIMIT_MB


def _snapshot() -> tuple[dict[int, list[int]], dict[int, int]]:
    """Una foto de `/proc`: los hijos de cada proceso y los bytes residentes de cada uno."""
    children: dict[int, list[int]] = {}
    resident: dict[int, int] = {}
    try:
        entries = [entry for entry in os.listdir(_PROC) if entry.isdigit()]
    except OSError:
        return children, resident
    for entry in entries:
        try:
            stat = (_PROC / entry / "stat").read_text(encoding="utf-8", errors="replace")
        except OSError:
            continue  # terminó entre el listado y la lectura
        # El nombre va entre paréntesis y puede traer espacios y paréntesis: lo que sigue al
        # último `)` es: estado, padre, …, y en la posición 22 (desde el estado), las páginas.
        fields = stat.rsplit(")", 1)[-1].split()
        if len(fields) < 22:
            continue
        children.setdefault(int(fields[1]), []).append(int(entry))
        resident[int(entry)] = int(fields[21]) * _PAGE
    return children, resident


def _tree(pid: int, children: dict[int, list[int]]) -> list[int]:
    ordered, pending = [], [pid]
    while pending:
        current = pending.pop()
        ordered.append(current)
        pending.extend(children.get(current, ()))
    return ordered


def _windows_rss(pid: int) -> int:
    try:
        import psutil
    except ImportError:  # viene con el Daimon instalado (extra `workbench`); en un clon puede faltar
        return 0

    used = 0
    with contextlib.suppress(psutil.Error):
        root = psutil.Process(pid)
        for member in (root, *root.children(recursive=True)):
            with contextlib.suppress(psutil.Error):  # terminó entre el listado y la lectura
                used += member.memory_info().rss
    return used


def tree_rss_bytes(pid: int) -> int:
    """Los bytes residentes de `pid` y de todos sus descendientes; 0 si ya no existe."""
    if is_windows():
        return _windows_rss(pid)
    children, resident = _snapshot()
    if pid not in resident:
        return 0
    return sum(resident.get(member, 0) for member in _tree(pid, children))


def tree_pids(pid: int) -> list[int]:
    """`pid` y sus descendientes, los más profundos primero (para matarlos de abajo hacia arriba)."""
    children, _resident = _snapshot()
    return _tree(pid, children)[::-1]


async def wait_until_over(pid: int, limit_bytes: int, *, interval_s: float = POLL_INTERVAL_S) -> int:
    """Espera hasta que el árbol de `pid` pase de `limit_bytes` y devuelve cuánto ocupaba.

    No vuelve nunca si no se pasa (quien llama la corre junto a la espera del comando y la
    cancela cuando el comando termina). Fuera de Linux y Windows no mide: espera para siempre.
    """
    measurable = sys.platform in ("linux", "win32")
    while True:
        if measurable:
            used = await asyncio.to_thread(tree_rss_bytes, pid)
            if used > limit_bytes:
                return used
        await asyncio.sleep(interval_s)
