"""Escribir una clave de la bóveda del bot sólo en el sitio que le corresponde. Sólo stdlib.

Antes de tipear, mira por el puerto de depuración de Chromium (sólo en el loopback del contenedor)
qué pestaña tiene el foco, de qué sitio es y en qué campo está el cursor. Si no es el sitio guardado
para esa clave, o una clave iría a un campo que no es de contraseña (y quedaría a la vista en la
próxima captura), no escribe nada. Es lo mismo que hace un gestor de contraseñas: el bot no puede
dejar la clave de GitHub en una página que se hace pasar por GitHub.
"""

from __future__ import annotations

import base64
import json
import os
import socket
import struct
import urllib.parse
import urllib.request
from collections.abc import Callable
from typing import Any

CDP = "http://127.0.0.1:9222"
#: Lo que se pregunta en cada pestaña: si tiene el foco, de qué sitio es y en qué campo está el cursor.
_FOCO = (
    "(() => { const e = document.activeElement; return [document.hasFocus(), location.protocol, "
    "location.hostname, e ? e.tagName : '', e && e.type ? String(e.type) : '']; })()"
)
#: Los campos donde va un usuario: los de texto de un formulario de ingreso.
_CAMPOS_USUARIO = frozenset({"text", "email", "tel", ""})
_SIN_PROXY = urllib.request.build_opener(urllib.request.ProxyHandler({}))


class Rechazo(ValueError):
    """No se escribe: el texto va al bot tal cual (nunca lleva la clave)."""


def sitio_coincide(host: str, sitio: str) -> bool:
    """`github.com` vale para `github.com` y `www.github.com`, no para `github.com.malo.io`."""
    host, sitio = host.lower().rstrip("."), sitio.lower().rstrip(".")
    return bool(sitio) and (host == sitio or host.endswith("." + sitio))


def comprobar(foco: list[Any] | None, sitio: str, campo: str) -> None:
    """Decide si se puede escribir con la pestaña que tiene el foco (`_FOCO`); si no, `Rechazo`."""
    if foco is None:
        raise Rechazo(
            "no hay una página de Chromium con el foco. Abrí la página de ingreso en Chromium y hacé clic en el campo"
        )
    _, protocolo, host, etiqueta, tipo = foco
    if protocolo != "https:":
        raise Rechazo(
            f"la página no es segura (https): no escribo claves ahí. Esperaba {sitio}"
        )
    if not sitio_coincide(str(host), sitio):
        raise Rechazo(
            f"la página con el foco es de {host or 'ningún sitio'}, no de {sitio}. No escribo ahí"
        )
    tipo = str(tipo).lower()
    if campo == "clave":
        if etiqueta != "INPUT" or tipo != "password":
            raise Rechazo(
                "el cursor no está en un campo de contraseña. Hacé clic en el campo de la contraseña"
            )
    elif etiqueta != "INPUT" or tipo not in _CAMPOS_USUARIO:
        raise Rechazo(
            "el cursor no está en un campo de texto. Hacé clic en el campo del usuario"
        )


# --- un cliente de WebSocket mínimo, para hablar con Chromium ---------------------------------------


def _frame(texto: str) -> bytes:
    """Un frame de texto enmascarado (los del cliente siempre van con máscara)."""
    datos = texto.encode("utf-8")
    largo = len(datos)
    cabeza = bytes([0x81])
    if largo < 126:
        cabeza += bytes([0x80 | largo])
    elif largo < 1 << 16:
        cabeza += bytes([0x80 | 126]) + struct.pack(">H", largo)
    else:
        cabeza += bytes([0x80 | 127]) + struct.pack(">Q", largo)
    mascara = os.urandom(4)
    return cabeza + mascara + bytes(b ^ mascara[i % 4] for i, b in enumerate(datos))


def _leer(sock: socket.socket, n: int) -> bytes:
    datos = b""
    while len(datos) < n:
        parte = sock.recv(n - len(datos))
        if not parte:
            raise ConnectionError("Chromium cortó la conexión")
        datos += parte
    return datos


def _leer_frame(sock: socket.socket) -> str:
    """Lee un frame de texto entero (Chromium manda las respuestas sin partir ni enmascarar)."""
    primero, segundo = _leer(sock, 2)
    largo = segundo & 0x7F
    if largo == 126:
        largo = struct.unpack(">H", _leer(sock, 2))[0]
    elif largo == 127:
        largo = struct.unpack(">Q", _leer(sock, 8))[0]
    if largo > 1 << 20:
        raise ConnectionError("respuesta demasiado grande")
    mascara = _leer(sock, 4) if segundo & 0x80 else b""
    datos = _leer(sock, largo)
    if mascara:
        datos = bytes(b ^ mascara[i % 4] for i, b in enumerate(datos))
    if primero & 0x0F != 0x1:
        return ""
    return datos.decode("utf-8")


def evaluar(ws_url: str, expresion: str, *, timeout: float = 5.0) -> Any:
    """Corre `expresion` en una pestaña por CDP (Runtime.evaluate) y devuelve el valor."""
    url = urllib.parse.urlparse(ws_url)
    if url.hostname not in ("127.0.0.1", "localhost") or not url.port:
        raise ConnectionError("Chromium tiene que estar en el loopback")
    with socket.create_connection((url.hostname, url.port), timeout=timeout) as sock:
        clave = base64.b64encode(os.urandom(16)).decode("ascii")
        # Sin Origin: Chromium sólo deja entrar sin él (una página web siempre lo manda).
        sock.sendall(
            (
                f"GET {url.path} HTTP/1.1\r\nHost: {url.hostname}:{url.port}\r\nUpgrade: websocket\r\n"
                f"Connection: Upgrade\r\nSec-WebSocket-Key: {clave}\r\nSec-WebSocket-Version: 13\r\n\r\n"
            ).encode("ascii")
        )
        cabecera = b""
        while b"\r\n\r\n" not in cabecera:
            cabecera += _leer(sock, 1)
            if len(cabecera) > 4096:
                raise ConnectionError("respuesta rara de Chromium")
        if b" 101 " not in cabecera.split(b"\r\n", 1)[0]:
            raise ConnectionError("Chromium no aceptó la conexión")
        # En un mundo aislado: comparte el DOM con la página pero no sus objetos, así que un script de
        # la página que reescriba `document.activeElement` o `HTMLInputElement.type` no engaña la mirada.
        arbol = _pedir(sock, 1, "Page.getFrameTree", {})
        marco = ((arbol.get("frameTree") or {}).get("frame") or {}).get("id")
        if not marco:
            raise ConnectionError("Chromium no dio el marco de la pestaña")
        mundo = _pedir(
            sock,
            2,
            "Page.createIsolatedWorld",
            {"frameId": marco, "worldName": "daimon-boveda"},
        )
        contexto = mundo.get("executionContextId")
        if not isinstance(contexto, int):
            raise ConnectionError("Chromium no armó el mundo aislado")
        valor = _pedir(
            sock,
            3,
            "Runtime.evaluate",
            {"expression": expresion, "returnByValue": True, "contextId": contexto},
        )
        return (valor.get("result") or {}).get("value")


def _pedir(
    sock: socket.socket, numero: int, metodo: str, parametros: dict[str, Any]
) -> dict[str, Any]:
    """Manda un pedido de CDP y espera su respuesta; un error de Chromium corta (nunca se adivina)."""
    sock.sendall(
        _frame(json.dumps({"id": numero, "method": metodo, "params": parametros}))
    )
    for _ in range(50):  # pueden llegar eventos antes de la respuesta
        mensaje = json.loads(_leer_frame(sock) or "{}")
        if mensaje.get("id") == numero:
            if "error" in mensaje:
                raise ConnectionError(f"Chromium rechazó {metodo}")
            return mensaje.get("result") or {}
    raise ConnectionError("Chromium no contestó")


def pestanas() -> list[str]:
    """Los WebSocket de las pestañas comunes (no las de la propia interfaz de Chromium)."""
    try:
        with _SIN_PROXY.open(f"{CDP}/json/list", timeout=5) as respuesta:
            lista = json.load(respuesta)
    except (OSError, ValueError):
        raise Rechazo(
            "Chromium no está abierto. Abrí la página de ingreso en Chromium"
        ) from None
    return [
        t["webSocketDebuggerUrl"]
        for t in lista
        if t.get("type") == "page" and t.get("webSocketDebuggerUrl")
    ]


#: Sitios donde el bot sólo mira: con una pestaña abierta en ellos no hace clic ni escribe. Es la misma
#: lista que `PROHIBIDOS` de la bóveda del host (un test exige que coincidan).
SOLO_MIRAR: tuple[str, ...] = ("traderepublic.com",)


def sitios_abiertos() -> list[str]:
    """Los sitios de las pestañas abiertas. Sin Chromium no hay ninguna."""
    try:
        with _SIN_PROXY.open(f"{CDP}/json/list", timeout=5) as respuesta:
            lista = json.load(respuesta)
    except (OSError, ValueError):
        return []
    hosts = []
    for pestana in lista if isinstance(lista, list) else []:
        if isinstance(pestana, dict) and pestana.get("type") == "page":
            url = urllib.parse.urlsplit(str(pestana.get("url") or ""))
            if url.scheme in ("http", "https") and url.hostname:
                hosts.append(url.hostname)
    return hosts


def solo_mirar_abierto() -> str | None:
    """El sitio de `SOLO_MIRAR` que está abierto en alguna pestaña, o None."""
    for host in sitios_abiertos():
        if any(sitio_coincide(host, sitio) for sitio in SOLO_MIRAR):
            return host
    return None


def foco_actual(
    lista: Callable[[], list[str]] = pestanas,
    preguntar: Callable[[str, str], Any] = evaluar,
) -> list[Any] | None:
    """La respuesta de `_FOCO` de la pestaña que tiene el foco, o None si ninguna lo tiene."""
    for ws in lista():
        try:
            foco = preguntar(ws, _FOCO)
        except (OSError, ValueError, ConnectionError):
            continue
        if isinstance(foco, list) and len(foco) == 5 and foco[0] is True:
            return foco
    return None


def escribir(
    texto: str,
    sitio: str,
    campo: str,
    *,
    tipear: Callable[[str], None],
    foco: Callable[[], list[Any] | None] = foco_actual,
) -> None:
    """Escribe `texto` si la pestaña con el foco es de `sitio` y el cursor está en el campo justo."""
    if campo not in ("usuario", "clave"):
        raise Rechazo("campo va 'usuario' o 'clave'")
    comprobar(foco(), sitio, campo)
    # De a una letra, mirando antes de cada una: un script de la página puede mover el foco después
    # de la primera, y el resto de la clave iría a otro campo. Cuesta un pedido al CDP por letra.
    for i, letra in enumerate(texto):
        if i:
            try:
                comprobar(foco(), sitio, campo)
            except Rechazo as error:
                raise Rechazo(
                    f"el foco cambió mientras escribía ({error}). Paré a la letra {i}."
                ) from None
        tipear(letra)
