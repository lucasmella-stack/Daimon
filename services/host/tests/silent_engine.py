"""Un motor de verdad, con su puerto, que todavía está leyendo el pedido: no manda ni los encabezados."""

from __future__ import annotations

import socket
import threading


class SilentEngine:
    """Contesta `first` a los primeros pedidos y a partir de ahí se queda callado, atento a si le cuelgan."""

    def __init__(self, *first: bytes) -> None:
        self._first = first
        self._server = socket.create_server(("127.0.0.1", 0))
        self._hung_up = threading.Event()
        self.reading = threading.Event()
        self.url = f"http://127.0.0.1:{self._server.getsockname()[1]}/v1"
        threading.Thread(target=self._serve, daemon=True).start()

    def _serve(self) -> None:
        with self._server:
            for answer in (*self._first, None):
                connection, _ = self._server.accept()
                with connection:
                    self._read(connection)
                    if answer is not None:
                        connection.sendall(answer)
                        continue
                    self.reading.set()
                    connection.settimeout(3)
                    try:
                        if not connection.recv(1):
                            self._hung_up.set()
                    except TimeoutError:
                        return

    @staticmethod
    def _read(connection: socket.socket) -> None:
        """El pedido entero: lo que quedara sin leer se confundiría con que siguen ahí."""
        head, _, body = connection.recv(65536).partition(b"\r\n\r\n")
        length = next(
            int(line.split(b":")[1]) for line in head.lower().split(b"\r\n") if line.startswith(b"content-length")
        )
        while len(body) < length:
            body += connection.recv(65536)

    @property
    def hung_up(self) -> bool:
        return self._hung_up.wait(1)
