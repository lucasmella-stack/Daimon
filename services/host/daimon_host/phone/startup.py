"""El arranque del host con la puerta del teléfono al lado."""

from __future__ import annotations

import asyncio
import errno
import logging
import socket
from typing import Protocol

LOG = logging.getLogger(__name__)
RETRY_S = 3.0


class Server(Protocol):
    async def serve(self) -> None: ...


def address_available(host: str) -> bool:
    """Si esta máquina ya tiene puesta la dirección donde escucha la puerta.

    Sólo «esa dirección no existe acá» es motivo para esperar: cualquier otro error lo tiene que mostrar uvicorn
    al abrir la puerta.
    """
    family = socket.AF_INET6 if ":" in host else socket.AF_INET
    with socket.socket(family, socket.SOCK_STREAM) as probe:
        try:
            probe.bind((host, 0))
        except OSError as exc:
            return exc.errno != errno.EADDRNOTAVAIL
    return True


async def serve_with_door(main: Server, door: Server, door_host: str, *, retry_s: float = RETRY_S) -> None:
    """Corre los dos servidores; la puerta espera a que exista su dirección.

    La dirección suele ser la de Tailscale, que al iniciar sesión tarda en aparecer y sin red no aparece. Abrir la
    puerta sin ella hace que uvicorn salga con SystemExit y se lleve puesto el host entero.
    """

    async def wait_address() -> None:
        if address_available(door_host):
            return
        LOG.warning("La puerta del teléfono espera la red: %s todavía no existe en esta máquina.", door_host)
        while not address_available(door_host):
            await asyncio.sleep(retry_s)
        LOG.warning("La red ya está: se abre la puerta del teléfono en %s.", door_host)

    serving = asyncio.ensure_future(main.serve())
    waiting = asyncio.ensure_future(wait_address())
    try:
        await asyncio.wait({serving, waiting}, return_when=asyncio.FIRST_COMPLETED)
        if serving.done():
            await serving
            return
        await waiting
        await asyncio.gather(serving, door.serve())
    finally:
        waiting.cancel()
