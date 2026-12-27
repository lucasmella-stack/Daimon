"""La API de la computadora del bot: ver la pantalla y usar mouse y teclado. Sólo stdlib.

Todo pide `Authorization: Bearer <PC_TOKEN>` salvo `/health`. Escucha en el contenedor; Docker la
publica sólo en el loopback de la máquina. Las acciones van por xdotool, la captura por scrot.
"""

from __future__ import annotations

import base64
import hmac
import json
import os
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

TOKEN = sys.stdin.readline().strip()
#: Mientras la persona tiene el control, ninguna acción corre, aunque llegue con el token. Lo prende y
#: lo apaga el host (`POST /control`) al tomarla y al devolverla.
TOMADA = threading.Event()
TECLA = set("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_+-")
MAX_TEXTO = 4000
#: El perfil de Chromium del bot y su base de cookies (la crea Chromium la primera vez que abre).
PERFIL = os.path.expanduser("~/.config/chromium")
COOKIES = os.path.join(PERFIL, "Default", "Cookies")
MAX_COOKIES = 3000
#: Las columnas que puede traer una cookie que manda Daimon (ya cifrada allá: acá no hay AES).
_COLUMNAS = {
    "host_key", "name", "encrypted_value", "path", "expires_utc", "is_secure", "is_httponly",
    "has_expires", "is_persistent", "samesite", "source_scheme", "source_port", "creation_utc",
    "last_access_utc", "last_update_utc", "priority",
}  # fmt: skip


def _xdotool(*args: str) -> None:
    subprocess.run(
        ["xdotool", *args], check=True, timeout=15, env={**os.environ, "DISPLAY": ":1"}
    )


def _tipear_secreto(texto: str) -> None:
    """Como `type`, pero el texto va por la entrada estándar: en los argumentos lo vería cualquier proceso."""
    subprocess.run(
        ["xdotool", "type", "--delay", "12", "--file", "-"],
        input=texto, text=True, check=True, timeout=60, env={**os.environ, "DISPLAY": ":1"},
    )  # fmt: skip


def _entero(valor: object, nombre: str) -> str:
    if (
        isinstance(valor, bool)
        or not isinstance(valor, int)
        or not 0 <= valor <= 10_000
    ):
        raise ValueError(f"{nombre} tiene que ser un número de píxeles")
    return str(valor)


def accion(datos: dict) -> None:
    tipo = datos.get("type")
    if tipo in ("click", "double_click", "right_click", "move"):
        # Sin --sync: si el puntero ya está ahí, xdotool espera un evento que nunca llega.
        _xdotool(
            "mousemove", _entero(datos.get("x"), "x"), _entero(datos.get("y"), "y")
        )
        if tipo != "move":
            boton = "3" if tipo == "right_click" else "1"
            _xdotool(
                "click", *(["--repeat", "2"] if tipo == "double_click" else []), boton
            )
    elif tipo == "type":
        texto = datos.get("text")
        if not isinstance(texto, str) or len(texto) > MAX_TEXTO:
            raise ValueError("el texto tiene que ser texto, de hasta 4000 caracteres")
        _xdotool("type", "--delay", "12", "--", texto)
    elif tipo == "key":
        teclas = datos.get("keys")
        if not isinstance(teclas, str) or not teclas or not set(teclas) <= TECLA:
            raise ValueError("las teclas van como ctrl+l, Return o alt+Tab")
        _xdotool("key", "--", teclas)
    elif tipo == "scroll":
        paso = datos.get("dy")
        if isinstance(paso, bool) or not isinstance(paso, int) or not -50 <= paso <= 50:
            raise ValueError("dy va de -50 a 50")
        _xdotool("click", "--repeat", str(max(abs(paso), 1)), "5" if paso > 0 else "4")
    else:
        raise ValueError("acción desconocida")


class Api(BaseHTTPRequestHandler):
    #: Un pedido que no termina de llegar no deja un hilo colgado para siempre.
    timeout = 10

    def log_message(
        self, *_args: object
    ) -> None:  # sin logs con el contenido de lo que se tipea
        return

    def _autorizado(self) -> bool:
        cabecera = self.headers.get("Authorization", "")
        return bool(TOKEN) and hmac.compare_digest(cabecera, f"Bearer {TOKEN}")

    def _responder(
        self, estado: int, cuerpo: bytes, tipo: str = "application/json"
    ) -> None:
        self.send_response(estado)
        self.send_header("Content-Type", tipo)
        self.send_header("Content-Length", str(len(cuerpo)))
        self.end_headers()
        self.wfile.write(cuerpo)

    def do_GET(self) -> None:
        if self.path == "/health":
            return self._responder(200, b'{"ok":true}')
        if not self._autorizado():
            return self._responder(401, b'{"error":"sin permiso"}')
        if self.path == "/cookies/version":
            try:
                return self._responder(
                    200, json.dumps({"version": version_cookies()}).encode()
                )
            except (ValueError, sqlite3.Error) as exc:
                return self._responder(500, json.dumps({"error": str(exc)}).encode())
        if self.path == "/screenshot":
            with tempfile.TemporaryDirectory() as carpeta:
                archivo = os.path.join(carpeta, "pantalla.png")
                subprocess.run(
                    ["scrot", "-o", archivo],
                    check=True,
                    timeout=15,
                    env={**os.environ, "DISPLAY": ":1"},
                )
                with open(archivo, "rb") as f:
                    return self._responder(200, f.read(), "image/png")
        self._responder(404, b'{"error":"no existe"}')

    def _secreto(self, datos: object) -> None:
        """Una clave de la bóveda: se escribe sólo si la pestaña con el foco es de su sitio (`secreto.py`)."""
        # Al usarlo: en el contenedor está al lado (/opt/pc), y quien importe api.py desde afuera no lo necesita.
        import secreto

        if not isinstance(datos, dict):
            raise ValueError("pedido mal armado")  # noqa: TRY004 - do_POST convierte ValueError en un 400
        texto, sitio, campo = datos.get("text"), datos.get("site"), datos.get("field")
        if (
            not isinstance(texto, str)
            or not texto
            or len(texto) > MAX_TEXTO
            or not isinstance(sitio, str)
        ):
            raise ValueError("pedido mal armado")
        try:
            secreto.escribir(texto, sitio, str(campo), tipear=_tipear_secreto)
        except secreto.Rechazo as exc:
            # El motivo va al bot: habla del sitio y del campo, nunca del texto.
            return self._responder(422, json.dumps({"error": str(exc)}).encode())
        return self._responder(200, b'{"ok":true}')

    def do_POST(self) -> None:
        if not self._autorizado():
            return self._responder(401, b'{"error":"sin permiso"}')
        if self.path not in ("/action", "/control", "/cookies", "/secret"):
            return self._responder(404, b'{"error":"no existe"}')
        try:
            tope = 4_000_000 if self.path == "/cookies" else 64_000
            largo = max(0, min(int(self.headers.get("Content-Length", "0")), tope))
            datos = json.loads(self.rfile.read(largo) or b"{}")
            if self.path == "/cookies":
                if TOMADA.is_set():
                    return self._responder(
                        409, b'{"error":"la persona tiene el control"}'
                    )
                escritas = escribir_cookies(
                    datos.get("rows") if isinstance(datos, dict) else None
                )
                return self._responder(200, json.dumps({"written": escritas}).encode())
            if self.path == "/control":
                if not isinstance(datos, dict) or not isinstance(
                    datos.get("persona"), bool
                ):
                    raise ValueError("persona va true o false")
                (TOMADA.set if datos["persona"] else TOMADA.clear)()
                return self._responder(200, b'{"ok":true}')
            if TOMADA.is_set():
                return self._responder(409, b'{"error":"la persona tiene el control"}')
            if self.path == "/secret":
                return self._secreto(datos)
            if isinstance(datos, dict) and datos.get("type") != "scroll":
                import secreto

                # El bot no opera: con Trade Republic abierto sólo mira (y baja para ver más).
                if secreto.solo_mirar_abierto():
                    error = "Trade Republic está abierto: ahí sólo miro. Hacer clic o escribir lo hace la persona."
                    return self._responder(403, json.dumps({"error": error}).encode())
            accion(datos)
        except (ValueError, json.JSONDecodeError, sqlite3.Error) as exc:
            return self._responder(400, json.dumps({"error": str(exc)}).encode())
        except subprocess.SubprocessError:
            return self._responder(500, b'{"error":"no se pudo hacer en la pantalla"}')
        self._responder(200, b'{"ok":true}')


def _cerrar_navegador() -> None:
    """Cierra el Chromium del bot (escribe su base al cerrar; con él abierto, lo nuestro se perdería)."""
    subprocess.run(["pkill", "-TERM", "-x", "chromium"], check=False)
    for _ in range(50):
        if (
            subprocess.run(
                ["pgrep", "-x", "chromium"], capture_output=True, check=False
            ).returncode
            != 0
        ):
            return
        time.sleep(0.2)
    subprocess.run(["pkill", "-KILL", "-x", "chromium"], check=False)
    time.sleep(0.5)


def version_cookies() -> int:
    """La versión de la base de cookies; si todavía no existe, abre Chromium sin ventana para crearla."""
    if not os.path.isfile(COOKIES):
        subprocess.run(
            # --dump-dom sale apenas carga la página (sin él, queda abierto hasta el timeout).
            ["timeout", "20", "chromium", "--headless=new", f"--user-data-dir={PERFIL}", "--dump-dom", "about:blank"],
            capture_output=True, check=False, env={**os.environ, "DISPLAY": ":1"},
        )  # fmt: skip
    if not os.path.isfile(COOKIES):
        raise ValueError("no se pudo crear el perfil del navegador")
    with sqlite3.connect(COOKIES) as base:
        fila = base.execute("SELECT value FROM meta WHERE key = 'version'").fetchone()
    return int(fila[0]) if fila else 0


def escribir_cookies(filas: object) -> int:
    """Guarda las cookies (ya cifradas) en el perfil del bot. Cierra su navegador antes."""
    if not isinstance(filas, list) or len(filas) > MAX_COOKIES:
        raise ValueError(f"van hasta {MAX_COOKIES} cookies")
    limpias = []
    for fila in filas:
        if (
            not isinstance(fila, dict)
            or not set(fila) <= _COLUMNAS
            or not {"host_key", "name", "encrypted_value"} <= set(fila)
        ):
            raise ValueError("una cookie vino con campos de más o de menos")
        limpia = dict(fila)
        limpia["encrypted_value"] = base64.b64decode(
            str(fila["encrypted_value"]), validate=True
        )
        limpias.append(limpia)
    version_cookies()
    _cerrar_navegador()
    with sqlite3.connect(COOKIES) as base:
        columnas = [c[1] for c in base.execute("PRAGMA table_info(cookies)")]
        for fila in limpias:
            completa = {
                c: fila.get(
                    c, "" if c in ("value", "top_frame_site_key", "path") else 0
                )
                for c in columnas
            }
            completa["value"] = ""
            completa["top_frame_site_key"] = ""
            nombres = ", ".join(columnas)
            base.execute(
                f"INSERT OR REPLACE INTO cookies ({nombres}) VALUES ({', '.join('?' for _ in columnas)})",
                [completa[c] for c in columnas],
            )
    return len(limpias)


if __name__ == "__main__":
    ThreadingHTTPServer(("0.0.0.0", 8090), Api).serve_forever()
