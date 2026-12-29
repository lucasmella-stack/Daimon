"""Los servidores donde pueden vivir las computadoras de los bots, por SSH.

Daimon no guarda llaves ni contraseñas: usa el `ssh` de la máquina con la configuración y las llaves
de la persona (`~/.ssh/config`, el agente). Lo que agrega es un envoltorio (`bin/ssh`) que todo lo
que corre Daimon por SSH usa (el CLI de docker con `-H ssh://…` y los túneles):

- `BatchMode=yes`: nunca pregunta nada por la terminal (una llave con frase sin agente falla, no cuelga).
- `StrictHostKeyChecking=yes` con los `known_hosts` de la persona y los de Daimon: un servidor sólo se
  usa si su huella ya se conocía o si la persona la confirmó en la app. Si cambia, no se conecta.

En el servidor hace falta Docker y que el usuario lo pueda usar. Los puertos de cada computadora
quedan en el loopback del servidor y llegan a esta máquina por un túnel (`Tuneles`).
"""

from __future__ import annotations

import json
import logging
import os
import re
import secrets
import shutil
import socket
import subprocess
import threading
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any

from .config import default_config_path
from .procesos import swap

logger = logging.getLogger(__name__)

#: `usuario@servidor` o `usuario@servidor:puerto`. Sin opciones de ssh escondidas (nada empieza con `-`).
_DIRECCION = re.compile(
    r"(?P<usuario>[a-z_][a-z0-9_.-]{0,31})@(?P<host>[A-Za-z0-9](?:[A-Za-z0-9.-]{0,252}[A-Za-z0-9])?)(?::(?P<puerto>\d{1,5}))?"
)
_ID = re.compile(r"srv_[0-9a-f]{12}")
TIEMPO_SSH = 20


class ServidorError(RuntimeError):
    """Algo no se pudo hacer con un servidor. El texto va a la pantalla tal cual."""


@dataclass(frozen=True, slots=True)
class Servidor:
    id: str
    nombre: str
    usuario: str
    host: str
    puerto: int = 22

    @property
    def destino(self) -> str:
        """Para el CLI de docker: `ssh://usuario@host:puerto`."""
        return f"ssh://{self.usuario}@{self.host}:{self.puerto}"

    def publico(self) -> dict[str, Any]:
        return {"id": self.id, "name": self.nombre, "address": f"{self.usuario}@{self.host}:{self.puerto}"}


def leer_direccion(texto: str) -> tuple[str, str, int]:
    """`usuario@host[:puerto]` -> (usuario, host, puerto), o error con lo que hay que escribir."""
    hecho = _DIRECCION.fullmatch((texto or "").strip())
    if not hecho:
        raise ServidorError(
            "Escribí la dirección como usuario@servidor (por ejemplo bot@mi-servidor.com o bot@203.0.113.7:2222)."
        )
    puerto = int(hecho["puerto"] or 22)
    if not 1 <= puerto <= 65535:
        raise ServidorError("El puerto va de 1 a 65535.")
    return hecho["usuario"], hecho["host"].lower(), puerto


class CarpetaSsh:
    """El envoltorio de ssh de Daimon y sus `known_hosts`, en la carpeta de configuración."""

    def __init__(self, base: Path) -> None:
        self.base = base
        self.bin = base / "bin"
        self.conocidos = base / "known_hosts"

    def preparar(self) -> None:
        self.bin.mkdir(parents=True, exist_ok=True, mode=0o700)
        self.conocidos.touch(mode=0o600, exist_ok=True)
        ssh_real = shutil.which("ssh") or "/usr/bin/ssh"
        propios = Path.home() / ".ssh" / "known_hosts"
        envoltorio = self.bin / "ssh"
        contenido = (
            "#!/bin/sh\n"
            "# Escrito por Daimon (bot_servers.py): ssh sin preguntas y sólo con huellas conocidas.\n"
            f"exec {_sh(ssh_real)} -o BatchMode=yes -o StrictHostKeyChecking=yes "
            f"-o {_sh('UserKnownHostsFile=' + _escape_espacios(propios) + ' ' + _escape_espacios(self.conocidos))} "
            '-o ConnectTimeout=15 -o ServerAliveInterval=15 -o ServerAliveCountMax=3 "$@"\n'
        )
        # Sólo si cambió, y de una vez: otro pedido puede estar usándolo en ese momento.
        if envoltorio.is_file() and envoltorio.read_text() == contenido:
            return
        temporal = self.bin / f".ssh.{os.getpid()}.{threading.get_ident()}"
        temporal.write_text(contenido)
        temporal.chmod(0o700)
        temporal.replace(envoltorio)

    def entorno(self) -> dict[str, str]:
        """El entorno para docker y los túneles: nuestro `ssh` primero en el PATH."""
        self.preparar()
        return {**os.environ, "PATH": f"{self.bin}{os.pathsep}{os.environ.get('PATH', '')}"}

    def real(self, usuario: str, host: str, puerto: int) -> tuple[str, int]:
        """El servidor y el puerto de verdad: un alias de `~/.ssh/config` se resuelve como lo hace ssh."""
        try:
            config = subprocess.run(
                ["ssh", "-G", "-p", str(puerto), "--", f"{usuario}@{host}"],
                capture_output=True, text=True, timeout=10, check=False,
            ).stdout  # fmt: skip
        except (FileNotFoundError, subprocess.TimeoutExpired):
            return host, puerto
        valores = dict(linea.split(" ", 1) for linea in config.splitlines() if " " in linea)
        real = valores.get("hostname", host).strip()
        try:
            puerto_real = int(valores.get("port", puerto))
        except ValueError:
            puerto_real = puerto
        if not _DIRECCION.fullmatch(f"x@{real}") or real.startswith("-"):
            return host, puerto
        return real, puerto_real

    def conocido(self, host: str, puerto: int) -> bool:
        """Si la huella ya está en los known_hosts de la persona o en los de Daimon."""
        nombre = host if puerto == 22 else f"[{host}]:{puerto}"
        for archivo in (Path.home() / ".ssh" / "known_hosts", self.conocidos):
            if not archivo.is_file():
                continue
            hecho = subprocess.run(
                ["ssh-keygen", "-F", nombre, "-f", str(archivo)],
                capture_output=True,
                text=True,
                timeout=10,
                check=False,
            )
            if hecho.returncode == 0 and hecho.stdout.strip():
                return True
        return False

    def huellas(self, host: str, puerto: int) -> list[tuple[str, str]]:
        """Las llaves que muestra el servidor: (línea para known_hosts, huella SHA256 para leer)."""
        try:
            escaneo = subprocess.run(
                ["ssh-keyscan", "-T", "10", "-p", str(puerto), "--", host],
                capture_output=True, text=True, timeout=20, check=False,
            )  # fmt: skip
        except (FileNotFoundError, subprocess.TimeoutExpired):
            raise ServidorError("No se pudo llegar al servidor por SSH.") from None
        lineas = [linea for linea in escaneo.stdout.splitlines() if linea.strip() and not linea.startswith("#")]
        if not lineas:
            raise ServidorError("No se pudo llegar al servidor por SSH: revisá la dirección y el puerto.")
        salida = []
        for linea in lineas:
            huella = subprocess.run(
                ["ssh-keygen", "-lf", "-"], input=linea + "\n", capture_output=True, text=True, timeout=10, check=False
            ).stdout.split()
            if len(huella) >= 2:
                salida.append((linea, f"{huella[-1].strip('()')} {huella[1]}"))
        if not salida:
            raise ServidorError("El servidor no mostró una llave que se pueda leer.")
        return salida

    def en_los_de_la_persona(self, host: str, puerto: int) -> bool:
        """Si el servidor está en `~/.ssh/known_hosts` (ese archivo es de la persona: Daimon no lo edita)."""
        propios = Path.home() / ".ssh" / "known_hosts"
        if not propios.is_file():
            return False
        nombre = host if puerto == 22 else f"[{host}]:{puerto}"
        hecho = subprocess.run(
            ["ssh-keygen", "-F", nombre, "-f", str(propios)], capture_output=True, text=True, timeout=10, check=False
        )
        return hecho.returncode == 0 and bool(hecho.stdout.strip())

    def olvidar(self, host: str, puerto: int) -> None:
        """Saca las huellas de ese servidor de los known_hosts de Daimon."""
        if not self.conocidos.is_file():
            return
        nombre = host if puerto == 22 else f"[{host}]:{puerto}"
        subprocess.run(
            ["ssh-keygen", "-R", nombre, "-f", str(self.conocidos)], capture_output=True, timeout=10, check=False
        )
        self.conocidos.with_name(self.conocidos.name + ".old").unlink(missing_ok=True)

    def confiar(self, lineas: list[str]) -> None:
        self.preparar()
        ya = set(self.conocidos.read_text().splitlines())
        with self.conocidos.open("a") as archivo:
            for linea in lineas:
                if linea not in ya:
                    archivo.write(linea + "\n")


def _sh(texto: str) -> str:
    return "'" + texto.replace("'", "'\\''") + "'"


def _escape_espacios(ruta: Path) -> str:
    # ssh separa la lista de UserKnownHostsFile por espacios.
    return str(ruta).replace(" ", "\\ ")


class Servidores:
    """La lista de servidores (sin secretos: nombre y dirección), en `bot-servers.json`."""

    def __init__(self, config_path: Path | None = None) -> None:
        base = (config_path or default_config_path()).parent
        self._archivo = base / "bot-servers.json"
        self.ssh = CarpetaSsh(base / "bot-servers")
        self._cierre = threading.Lock()

    def lista(self) -> list[Servidor]:
        try:
            datos = json.loads(self._archivo.read_text())
        except (OSError, ValueError):
            return []
        campos = ("id", "nombre", "usuario", "host", "puerto")
        return [
            Servidor(**{k: d[k] for k in campos if k in d})
            for d in datos
            if isinstance(d, dict) and _ID.fullmatch(str(d.get("id", ""))) and all(k in d for k in campos[:4])
        ]

    def get(self, servidor_id: str) -> Servidor:
        for servidor in self.lista():
            if servidor.id == servidor_id:
                return servidor
        raise ServidorError("Ese servidor no está en la lista.")

    def agregar(self, nombre: str, direccion: str) -> Servidor:
        usuario, host, puerto = leer_direccion(direccion)
        nombre = " ".join((nombre or "").split())[:60] or host
        with self._cierre:
            actuales = self.lista()
            if any((s.usuario, s.host, s.puerto) == (usuario, host, puerto) for s in actuales):
                raise ServidorError("Ese servidor ya está agregado.")
            nuevo = Servidor(f"srv_{secrets.token_hex(6)}", nombre, usuario, host, puerto)
            self._guardar([*actuales, nuevo])
        return nuevo

    def quitar(self, servidor_id: str) -> None:
        with self._cierre:
            self._guardar([s for s in self.lista() if s.id != servidor_id])

    def _guardar(self, servidores: list[Servidor]) -> None:
        self._archivo.parent.mkdir(parents=True, exist_ok=True)
        temporal = self._archivo.with_suffix(".tmp")
        temporal.write_text(json.dumps([asdict(s) for s in servidores], ensure_ascii=False, indent=2))
        temporal.chmod(0o600)
        swap(temporal, self._archivo)


def puerto_libre() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


class Tuneles:
    """Un túnel SSH por computadora remota: sus dos puertos del servidor, en el loopback de acá."""

    def __init__(self, carpeta: CarpetaSsh) -> None:
        self._ssh = carpeta
        self._abiertos: dict[str, tuple[subprocess.Popen[bytes], tuple[int, int], tuple[int, int]]] = {}
        self._cierre = threading.Lock()

    def abrir(self, clave: str, servidor: Servidor, remotos: tuple[int, int]) -> tuple[int, int]:
        """Los puertos locales para (noVNC, API) del servidor. Reusa el túnel si sigue vivo y apunta igual."""
        with self._cierre:
            actual = self._abiertos.get(clave)
            if actual and actual[0].poll() is None and actual[1] == remotos:
                return actual[2]
            if actual:
                _terminar(actual[0])
            locales = (puerto_libre(), puerto_libre())
            proceso = subprocess.Popen(
                [
                    "ssh", "-N",
                    "-o", "ExitOnForwardFailure=yes",
                    "-L", f"127.0.0.1:{locales[0]}:127.0.0.1:{remotos[0]}",
                    "-L", f"127.0.0.1:{locales[1]}:127.0.0.1:{remotos[1]}",
                    "-p", str(servidor.puerto),
                    "--", f"{servidor.usuario}@{servidor.host}",
                ],
                env=self._ssh.entorno(),
                stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                start_new_session=True,
            )  # fmt: skip
            self._abiertos[clave] = (proceso, remotos, locales)
        _esperar_puerto(locales[1], proceso)
        return locales

    def cerrar(self, clave: str) -> None:
        with self._cierre:
            actual = self._abiertos.pop(clave, None)
        if actual:
            _terminar(actual[0])

    def cerrar_todos(self) -> None:
        for clave in list(self._abiertos):
            self.cerrar(clave)


def _esperar_puerto(puerto: int, proceso: subprocess.Popen[bytes], segundos: float = 15) -> None:
    import time

    limite = time.monotonic() + segundos
    while time.monotonic() < limite:
        if proceso.poll() is not None:
            raise ServidorError("No se pudo abrir el túnel al servidor.")
        with socket.socket() as s:
            s.settimeout(0.5)
            if s.connect_ex(("127.0.0.1", puerto)) == 0:
                return
        time.sleep(0.2)
    raise ServidorError("El túnel al servidor tardó demasiado en abrirse.")


def _terminar(proceso: subprocess.Popen[bytes]) -> None:
    proceso.terminate()
    try:
        proceso.wait(timeout=5)
    except subprocess.TimeoutExpired:
        proceso.kill()
