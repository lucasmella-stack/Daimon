"""Quién tiene tomado un trabajo: este proceso en esta máquina (`máquina:pid`).

Lo usan las aprobaciones externas del kernel y el reloj de los bots para que dos
hosts sobre la misma base (uno de prueba, por ejemplo) no corran lo mismo dos
veces, y para que, al arrancar, sólo se recupere lo que tomó un proceso que ya
no existe.
"""

from __future__ import annotations

import os
import socket


def _process_alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True  # existe, aunque sea de otro usuario
    return True


def claimant() -> str:
    """Este proceso en esta máquina."""
    return f"{socket.gethostname()}:{os.getpid()}"


def claimant_dead(claimed_by: str | None) -> bool:
    """Si el proceso que tomó el trabajo ya no existe. De otra máquina no se sabe: se asume vivo."""
    if not claimed_by:
        return True
    host, _, pid = claimed_by.rpartition(":")
    if host != socket.gethostname() or not pid.isdigit():
        return False
    return not _process_alive(int(pid))
