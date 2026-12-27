"""«Sólo ver» del escritorio en vivo, hecho cumplir en la puerta y no en la página (16/12).

Con el control tomado desde el teléfono (23/12), teclado, mouse y portapapeles pasan; se pregunta en
cada mensaje, así que al devolverlo dejan de pasar en la misma conexión.

`view_only=1` es un parámetro de noVNC: un cliente propio con la cookie podía mandar teclado y mouse
por el mismo websocket. Acá se lee lo que manda el teléfono como lo que es, un flujo RFB 3.8, y sólo
pasa lo que hace falta para mirar. Lo demás se descarta; lo que no se entiende corta la conexión.

Del cliente al servidor, RFB 3.8 (RFC 6143):
1. versión (12 bytes), tipo de seguridad (1), y con «VNC auth» (tipo 2) la respuesta (16);
2. ClientInit (1);
3. mensajes: SetPixelFormat (0, 20 bytes), SetEncodings (2, 4 + 4·n), FramebufferUpdateRequest (3, 10),
   KeyEvent (4, 8), PointerEvent (5, 6), ClientCutText (6, 8 + largo; el extendido de noVNC manda el
   largo en negativo), EnableContinuousUpdates (150, 10), ClientFence (248, 9 + largo) y la tecla
   extendida de QEMU (255, 12).
"""

from __future__ import annotations

import struct
from collections.abc import Callable

VNC_AUTH = 2
# Lo que se descarta: teclado, mouse y portapapeles (escribir en el escritorio del bot).
DROPPED = {4: "teclado", 5: "mouse", 6: "portapapeles", 255: "teclado extendido"}
# Lo más que se junta en memoria de un portapapeles del teléfono.
MAX_CLIPBOARD = 1 << 20


class RfbViolation(Exception):
    """El teléfono mandó algo que no es RFB 3.8 de un visor: la conexión se corta."""


class ViewOnlyFilter:
    """Recibe lo que manda el teléfono (en trozos cualesquiera) y devuelve lo que puede pasar."""

    def __init__(self, controls: Callable[[], bool] = lambda: False) -> None:
        self._controls = controls
        self._buffer = b""
        self._stage = "version"
        self.dropped = 0

    def feed(self, data: bytes) -> bytes:
        self._buffer += data
        out = bytearray()
        while True:
            taken = self._next()
            if taken is None:
                return bytes(out)
            chunk, keep = taken
            if keep:
                out += chunk
            else:
                self.dropped += 1

    def _take(self, size: int) -> bytes | None:
        if len(self._buffer) < size:
            return None
        chunk, self._buffer = self._buffer[:size], self._buffer[size:]
        return chunk

    def _next(self) -> tuple[bytes, bool] | None:  # noqa: PLR0911 — una rama por etapa y por mensaje
        if self._stage == "version":
            chunk = self._take(12)
            if chunk is None:
                return None
            if not chunk.startswith(b"RFB 003.00"):
                raise RfbViolation("no empieza con la versión de RFB")
            self._stage = "security"
            return chunk, True
        if self._stage == "security":
            chunk = self._take(1)
            if chunk is None:
                return None
            self._stage = "auth" if chunk[0] == VNC_AUTH else "init"
            return chunk, True
        if self._stage == "auth":
            chunk = self._take(16)
            if chunk is None:
                return None
            self._stage = "init"
            return chunk, True
        if self._stage == "init":
            chunk = self._take(1)
            if chunk is None:
                return None
            self._stage = "messages"
            return chunk, True
        return self._message()

    def _message(self) -> tuple[bytes, bool] | None:
        if not self._buffer:
            return None
        kind = self._buffer[0]
        size = self._size(kind)
        if size is None:
            return None
        chunk = self._take(size)
        if chunk is None:
            return None
        return chunk, kind not in DROPPED or self._controls()

    def _size(self, kind: int) -> int | None:
        """Cuántos bytes ocupa el mensaje que empieza en el buffer, o None si todavía no se sabe."""
        fixed = {0: 20, 3: 10, 4: 8, 5: 6, 150: 10, 255: 12}
        if kind in fixed:
            return fixed[kind]
        if kind == 2:  # SetEncodings: tipo, relleno, cantidad (u16) y 4 bytes por cada una
            if len(self._buffer) < 4:
                return None
            return 4 + 4 * struct.unpack(">H", self._buffer[2:4])[0]
        if kind == 6:  # ClientCutText: tipo, relleno (3), largo (i32) y el texto
            if len(self._buffer) < 8:
                return None
            length = abs(struct.unpack(">i", self._buffer[4:8])[0])
            if length > MAX_CLIPBOARD:
                raise RfbViolation("portapapeles demasiado grande")
            return 8 + length
        if kind == 248:  # ClientFence: tipo, relleno (3), flags (u32), largo (u8) y el contenido
            if len(self._buffer) < 9:
                return None
            return 9 + self._buffer[8]
        raise RfbViolation(f"mensaje RFB desconocido del teléfono: {kind}")
