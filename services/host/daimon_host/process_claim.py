"""Quién tiene tomado un trabajo: este proceso en esta máquina (`máquina:pid`).

Lo usan las aprobaciones externas del kernel y el reloj de los bots para que dos
hosts sobre la misma base (uno de prueba, por ejemplo) no corran lo mismo dos
veces, y para que, al arrancar, sólo se recupere lo que tomó un proceso que ya
no existe.
"""

from __future__ import annotations

import os
import socket

from .procesos import alive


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
    return not alive(int(pid))
