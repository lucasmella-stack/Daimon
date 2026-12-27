"""¿Una dirección es de esta máquina? Lo que manda la visión y el código fijo no puede salir de acá.

La captura de pantalla y el código de la corrida viajan a esas direcciones sin pasar por el
selector de motores: si alguien deja en el `.env` una de otra máquina, saldrían sin que nadie lo
note. Una sola lista para los dos (/optimus, 13/11).
"""

from __future__ import annotations

from urllib.parse import urlsplit

LOCAL_HOSTS = ("127.0.0.1", "localhost", "::1")


def is_local_url(url: str) -> bool:
    """True si el host de la URL es esta máquina (por nombre, no por resolución DNS)."""
    try:
        host = urlsplit(url).hostname or ""
    except ValueError:
        return False
    return host in LOCAL_HOSTS
