"""¿Sigue escuchando alguien? Lo avisa quien entrega la respuesta y lo consulta quien la lee del modelo.

Un generador sólo se puede cerrar cuando cede algo. Un modelo que piensa no cede —manda línea tras línea sin una
palabra para mostrar— y uno que todavía lee el pedido no manda ni líneas: sin mirar el aviso en cada una, y sin
cortarle la conexión, parar esperaba a la primera palabra.
"""

from __future__ import annotations

import contextlib
import socket
import threading
from collections.abc import Callable, Iterator
from contextvars import ContextVar
from typing import Any


class Notice:
    """El aviso de un pedido. Al darlo se corta también la conexión de la que el turno está esperando."""

    def __init__(self) -> None:
        self._given = False
        self._connection: socket.socket | None = None
        self._lock = threading.Lock()

    def is_set(self) -> bool:
        return self._given

    def set(self) -> None:
        with self._lock:
            self._given = True
            self._hang_up()

    def waits_on(self, connection: socket.socket | None) -> None:
        """La conexión con el modelo; None cuando terminó: de ahí en más ya no es de este pedido."""
        with self._lock:
            self._connection = connection
            if self._given:
                self._hang_up()

    def _hang_up(self) -> None:
        if self._connection is None:
            return
        with contextlib.suppress(OSError):  # ya la había cerrado el otro lado
            # El de `socket` a propósito: el de una conexión cifrada le saca el cifrado al hilo que la está leyendo.
            socket.socket.shutdown(self._connection, socket.SHUT_RDWR)


#: El aviso del pedido en curso. Los hilos en los que corre el turno heredan el contexto; sin aviso, siempre hay
#: alguien (los bots y las charlas del teléfono siguen solos a propósito).
gone: ContextVar[Notice | None] = ContextVar("daimon_listener_gone", default=None)


class NobodyListens(BaseException):
    """El que preguntó se fue. No es una falla del modelo: ningún reintento ni respaldo la tiene que atajar."""


def still_there() -> None:
    """No hace nada si alguien escucha; si no, corta el turno."""
    notice = gone.get()
    if notice is not None and notice.is_set():
        raise NobodyListens


@contextlib.contextmanager
def hanging_up() -> Iterator[Callable[[str, dict[str, Any]], None]]:
    """El `trace` de httpx para un pedido al modelo: con él, la conexión se corta apenas el que preguntó se va."""
    notice = gone.get()

    def trace(_event: str, info: dict[str, Any]) -> None:
        # Es la conexión al abrirla y, si va cifrada, otra vez al cifrarla: vale la última.
        opened = getattr(info.get("return_value"), "get_extra_info", None)
        if notice is not None and opened is not None:
            notice.waits_on(opened("socket"))

    try:
        yield trace
    finally:
        if notice is not None:
            notice.waits_on(None)
