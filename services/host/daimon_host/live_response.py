"""Una respuesta en vivo que se corta en el acto cuando el que escucha se va.

`StreamingResponse` cancela la entrega, pero suelta el generador sin cerrarlo: el pedido al motor queda abierto
hasta que Python junta la basura. Con el botón de parar, el modelo de la PC seguía escribiendo para nadie y el
mensaje siguiente esperaba; con la nube, lo que nadie leía se cobraba.
"""

from __future__ import annotations

import logging
from collections.abc import Generator, Iterable
from typing import Any

import anyio
from fastapi.responses import StreamingResponse
from starlette.types import Receive, Scope, Send

from . import listener

logger = logging.getLogger(__name__)


def _owned(pieces: Iterable[Any]) -> Generator[Any]:
    """Los trozos, en un generador propio: cerrarlo cierra al que los da, sea generador o no."""
    try:
        yield from pieces
    except listener.NobodyListens:
        return


class LiveResponse(StreamingResponse):
    """Para lo que se lee de otro lado (un modelo, una voz, un motor) mientras se entrega."""

    def __init__(self, pieces: Iterable[Any], **kwargs: Any) -> None:
        self._pieces = _owned(pieces)
        self._gone = listener.Notice()
        super().__init__(self._pieces, **kwargs)

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        listener.gone.set(self._gone)
        try:
            await super().__call__(scope, receive, send)
        finally:
            # Cerrar espera a la red, y acá ya llegó la cancelación: va protegido y en otro hilo.
            with anyio.CancelScope(shield=True):
                await anyio.to_thread.run_sync(self._close)

    async def listen_for_disconnect(self, receive: Receive) -> None:
        try:
            await super().listen_for_disconnect(receive)
        finally:
            # También cuando lo cancelan (el host que se apaga): la entrega espera al hilo que está leyendo.
            self._gone.set()

    def _close(self) -> None:
        try:
            self._pieces.close()
        except ValueError:
            # Sólo si el host se apaga con un trozo a medio leer: ese hilo ya tiene el aviso y corta solo.
            logger.debug("la respuesta en vivo sigue leyendo; se corta sola", exc_info=True)
