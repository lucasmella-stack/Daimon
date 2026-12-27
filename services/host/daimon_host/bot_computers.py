"""La computadora de cada bot: un contenedor con escritorio que el bot opera y la persona ve y toma.

Cada bot tiene a lo sumo una, con nombre `daimon-pc-<bot>` y una carpeta propia (volumen
`daimon-pc-<bot>`) que sobrevive reinicios y apagados. Se maneja con el CLI de `docker` (sin SDK).

Seguridad del contenedor: arranca como root sólo para poner reglas que tiran el tráfico a redes
privadas (la máquina por la puerta de Docker, la red local, el tailnet) y pasa a un usuario sin sudo y
sin capacidades (`red.sh`); `no-new-privileges`, tope de memoria, CPU y procesos, DNS público, y los
puertos (noVNC y la API) publicados sólo en el loopback de la máquina. La clave
de VNC y el token de la API son por computadora, van cifrados con la bóveda del correo
(`bot-computers.json/.key`) y nunca se loguean. Docker la reinicia si se cae (`unless-stopped`).

Quién la usa (`control`): el bot, o la persona cuando toma el control; mientras la tiene la persona,
el bot no la toca (paso 2).
"""

from __future__ import annotations

import json
import logging
import os
import re
import secrets
import shutil
import subprocess
import threading
import time
import urllib.request
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from .bot_servers import Servidor, ServidorError, Servidores, Tuneles
from .config import default_config_path

logger = logging.getLogger(__name__)

#: Subir el número cuando cambia `services/bot-computer`: las computadoras creadas con otra imagen
#: se marcan viejas y el panel ofrece actualizarlas (conservan su carpeta y sus claves).
IMAGEN = "daimon-pc:4"
#: Red propia: una computadora no alcanza a otra ni a otros contenedores de la máquina.
RED = "daimon-pc"
#: Dónde está el Dockerfile, para construirla si falta.
CONTEXTO = Path(__file__).resolve().parents[2] / "bot-computer"
MEMORIA = "2g"
CPUS = "2"
PROCESOS = "1024"
TIEMPO = 60
#: Cada cuánto, como mucho, se reinicia sola una computadora que quedó con problemas.
ESPERA_REINICIO = 300.0
#: Hacia el loopback de la máquina, sin proxies del entorno ni redirecciones.
_SIN_PROXY = urllib.request.build_opener(urllib.request.ProxyHandler({}))
_ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,80}")
#: La carpeta del bot adentro de su computadora (el volumen que sobrevive a «Actualizar»).
CASA = "/home/bot"
#: Tope de una carpeta listada y de un archivo bajado.
MAX_ARCHIVOS = 500
MAX_BAJADA = 500 * 1024 * 1024
_TIPOS = {"d": "dir", "f": "file", "l": "link"}


class ComputadoraError(RuntimeError):
    """Algo no se pudo hacer con la computadora. El texto va a la pantalla tal cual."""


@dataclass(frozen=True, slots=True)
class Estado:
    existe: bool
    estado: str  # "sin_crear" | "creando" | "encendida" | "arrancando" | "apagada" | "con_problemas"
    vnc_port: int | None = None
    api_port: int | None = None
    #: Creada con una imagen anterior a `IMAGEN` (otro escritorio, otros programas).
    vieja: bool = False
    #: La imagen con la que se creó; la tiene esa máquina seguro (la nueva, quizá no).
    imagen: str | None = None

    def publico(self) -> dict[str, Any]:
        return {"exists": self.existe, "state": self.estado, "outdated": self.vieja}


def _zona() -> str:
    """La zona horaria de esta máquina (la misma que usan los bots para programar), o UTC."""
    from .bots.schedule import local_tz_name

    zona = local_tz_name()
    return zona if re.fullmatch(r"[A-Za-z0-9_+\-]+(/[A-Za-z0-9_+\-]+){0,2}", zona) else "UTC"


def _motivo_ssh(stderr: str) -> str | None:
    """Por qué falló Docker por SSH, en palabras; None si no se reconoce."""
    error = stderr.lower()
    if "host key verification failed" in error or "remote host identification has changed" in error:
        return (
            "La huella del servidor cambió desde que la confirmaste: puede ser que lo hayan reinstalado o que "
            "alguien se haga pasar por él. No me conecto. Si lo reinstalaste vos, volvé a confirmar la huella en "
            "Conexiones → Servidores."
        )
    if "permission denied (publickey" in error or "permission denied, please try again" in error:
        return "El servidor no aceptó tu llave SSH. Probá `ssh usuario@servidor` en una terminal: tiene que entrar sin pedir contraseña."
    if "command not found" in error or ("docker" in error and "not found" in error):
        return "En el servidor no está Docker (o el usuario no lo tiene en el PATH)."
    if "docker.sock" in error and "permission denied" in error:
        return (
            "El usuario no puede usar Docker en el servidor. Sumarlo al grupo docker lo deja hacer todo en ese "
            "servidor (equivale a root): mejor un usuario sólo para los bots."
        )
    if any(
        motivo in error
        for motivo in (
            "could not resolve",
            "connection refused",
            "timed out",
            "no route to host",
            "network is unreachable",
            "host is down",
        )
    ):
        return "No se pudo llegar al servidor: revisá la dirección, el puerto y que esté prendido."
    return None


def _ruta_en_casa(ruta: str) -> str:
    """La ruta pedida como `/home/bot/...`, sin salir de la carpeta ni entrar a lo oculto.

    Lo oculto (el perfil del navegador, sus sesiones) no se muestra: es del bot, no del panel.
    """
    if "\x00" in ruta or "\\" in ruta or ruta.startswith("/"):
        raise ComputadoraError("Esa ruta no es de la carpeta del bot.")
    partes = [p for p in ruta.split("/") if p]
    if any(p in (".", "..") or p.startswith(".") for p in partes):
        raise ComputadoraError("Esa ruta no es de la carpeta del bot.")
    return "/".join([CASA, *partes])


def _nombre(bot_id: str) -> str:
    if not _ID.fullmatch(bot_id):
        raise ComputadoraError("Ese bot no tiene un id válido.")
    return f"daimon-pc-{bot_id}"


class Docker:
    """El CLI de docker, aislado para poder reemplazarlo en las pruebas.

    Con `destino` (`ssh://usuario@host:puerto`) habla con el Docker de un servidor por SSH, con el
    envoltorio de ssh de Daimon en el `entorno` (ver `bot_servers.py`).
    """

    def __init__(
        self, ejecutable: str | None = None, *, destino: str | None = None, entorno: dict[str, str] | None = None
    ) -> None:
        self._docker = ejecutable or shutil.which("docker") or "docker"
        self._destino = destino
        self._entorno = entorno

    def __call__(self, *args: str, timeout: int = TIEMPO) -> subprocess.CompletedProcess[str]:
        previo = ("-H", self._destino) if self._destino else ()
        try:
            return subprocess.run(
                [self._docker, *previo, *args],
                capture_output=True,
                text=True,
                timeout=timeout,
                check=False,
                env=self._entorno,
            )
        except FileNotFoundError:
            raise ComputadoraError("Docker no está instalado en esta compu.") from None
        except subprocess.TimeoutExpired:
            if self._destino:
                # Por SSH, lo que tarda casi siempre es llegar: el servidor apagado o fuera de la red.
                raise ComputadoraError(
                    "El servidor no contestó a tiempo: revisá que esté prendido y conectado a la red."
                ) from None
            raise ComputadoraError("Docker tardó demasiado en contestar.") from None

    def con_archivo(
        self, *args: str, entrada: Path | None = None, salida: Path | None = None, timeout: int = 900
    ) -> subprocess.CompletedProcess[bytes]:
        """Como llamarlo, pero con un archivo como entrada o salida (copias grandes, sin pasar por memoria)."""
        previo = ("-H", self._destino) if self._destino else ()
        try:
            with (
                open(entrada, "rb") if entrada else open(os.devnull, "rb") as stdin,
                open(salida, "wb") if salida else open(os.devnull, "wb") as stdout,
            ):
                return subprocess.run(
                    [self._docker, *previo, *args],
                    stdin=stdin,
                    stdout=stdout,
                    stderr=subprocess.PIPE,
                    timeout=timeout,
                    check=False,
                    env=self._entorno,
                )
        except FileNotFoundError:
            raise ComputadoraError("Docker no está instalado en esta compu.") from None
        except subprocess.TimeoutExpired:
            raise ComputadoraError("La copia tardó demasiado.") from None


class BovedaPC:
    """La clave de VNC y el token de la API de cada computadora, cifrados."""

    def __init__(self, config_path: Path | None = None) -> None:
        from .mail.vault import MailVault

        base = config_path or default_config_path()
        self._vault = MailVault(base.with_name("bot-computers.json"), base.with_name("bot-computers.key"))

    def secretos(self, bot_id: str) -> dict[str, str] | None:
        try:
            return json.loads(self._vault.refresh_token(bot_id))
        except KeyError:
            return None

    def guardar(self, bot_id: str, secretos: dict[str, str]) -> None:
        self._vault.put_account(bot_id, json.dumps(secretos))

    def borrar(self, bot_id: str) -> None:
        self._vault.delete_account(bot_id)

    def bots(self) -> list[str]:
        """Los bots que tienen computadora (los que tienen secretos guardados)."""
        return [cuenta.email for cuenta in self._vault.accounts()]


class Computadoras:
    """Crear, mirar, encender, apagar y borrar la computadora de cada bot."""

    def __init__(
        self,
        boveda: BovedaPC,
        *,
        docker: Docker | None = None,
        servidores: Servidores | None = None,
        docker_para: Callable[[Servidor], Docker] | None = None,
        tuneles: Tuneles | None = None,
    ) -> None:
        self._boveda = boveda
        self._docker = docker or Docker()
        # Los servidores donde también pueden vivir (paso 3); sin ellos, sólo esta compu.
        self._servidores = servidores
        if docker_para is None and servidores is not None:
            docker_para = lambda servidor: Docker(destino=servidor.destino, entorno=servidores.ssh.entorno())  # noqa: E731
        self._docker_para = docker_para
        self._tuneles = tuneles or (Tuneles(servidores.ssh) if servidores else None)
        #: Cuándo se reinició sola cada una por última vez (si queda «con problemas»).
        self._reinicios: dict[str, float] = {}
        #: Dónde se está creando cada una (antes de que haya secretos guardados con su lugar).
        self._lugar_nuevo: dict[str, str | None] = {}
        self._control: dict[str, str] = {}
        #: Lo que el bot le pidió a la persona con `pedir_control`, hasta que ella la toma o la apaga.
        self._pedidos: dict[str, str] = {}
        #: Las que se están creando (armar la imagen la primera vez tarda minutos) y el último error.
        self._creando: set[str] = set()
        self._errores: dict[str, str] = {}
        self._cierre = threading.Lock()

    # --- estado ------------------------------------------------------------------------------------

    def disponible(self) -> bool:
        """Si hay algún lugar donde crearla: Docker en esta compu o un servidor agregado."""
        if self._servidores is not None and self._servidores.lista():
            return True
        return self.docker_local()

    def docker_local(self) -> bool:
        try:
            return self._docker("version", "--format", "{{.Server.Version}}", timeout=10).returncode == 0
        except ComputadoraError:
            return False

    # --- dónde vive --------------------------------------------------------------------------------

    def lugar(self, bot_id: str) -> str | None:
        """El id del servidor donde vive (o se está creando), o None si es en esta compu."""
        if bot_id in self._lugar_nuevo:
            return self._lugar_nuevo[bot_id]
        secretos = self._boveda.secretos(bot_id)
        return (secretos or {}).get("lugar") or None

    def nombre_del_lugar(self, bot_id: str) -> str | None:
        """El nombre del servidor, para la pantalla; None si es en esta compu."""
        servidor_id = self.lugar(bot_id)
        if servidor_id is None or self._servidores is None:
            return None
        try:
            return self._servidores.get(servidor_id).nombre
        except ServidorError:
            return "un servidor que ya no está en la lista"

    def cerrar_tuneles(self) -> None:
        """Al apagar el host: los túneles SSH no quedan huérfanos."""
        if self._tuneles is not None:
            self._tuneles.cerrar_todos()

    def en_servidor(self, servidor_id: str) -> list[str]:
        """Los bots cuya computadora vive en ese servidor."""
        return [bot for bot in self._boveda.bots() if self.lugar(bot) == servidor_id]

    def tiene(self, bot_id: str) -> bool:
        """Si el bot tiene computadora, sin preguntarle a Docker: vale aunque su servidor no conteste."""
        return bot_id in self._creando or self._boveda.secretos(bot_id) is not None

    def probar_servidor(self, servidor: Servidor) -> None:
        """Que se pueda entrar por SSH y usar Docker allá. Si no, el motivo en palabras."""
        if self._docker_para is None:
            raise ComputadoraError("Este Daimon no tiene servidores para computadoras.")
        hecho = self._docker_para(servidor)("version", "--format", "{{.Server.Version}}", timeout=60)
        if hecho.returncode == 0:
            return
        raise ComputadoraError(_motivo_ssh(hecho.stderr) or "No se pudo usar Docker en el servidor por SSH.")

    def _servidor(self, servidor_id: str) -> Servidor:
        if self._servidores is None:
            raise ComputadoraError("Este Daimon no tiene servidores para computadoras.")
        try:
            return self._servidores.get(servidor_id)
        except ServidorError as exc:
            raise ComputadoraError(str(exc)) from None

    def _d(self, bot_id: str) -> Docker:
        """El Docker del lugar de esa computadora."""
        servidor_id = self.lugar(bot_id)
        if servidor_id is None:
            return self._docker
        servidor = self._servidor(servidor_id)
        assert self._docker_para is not None
        return self._docker_para(servidor)

    def error(self, bot_id: str) -> str | None:
        """Por qué falló la última creación (si falló)."""
        return self._errores.get(bot_id)

    def estado(self, bot_id: str) -> Estado:
        _nombre(bot_id)  # un id malo no llega a Docker
        if bot_id in self._creando:
            return Estado(False, "creando")
        try:
            estado = self._estado_docker(bot_id)
        except ComputadoraError:
            # Sin Docker acá y sin computadora en un servidor: no hay nada creado, no es un error.
            if self.lugar(bot_id) is None and not self.docker_local():
                return Estado(False, "sin_crear")
            raise
        if estado.estado == "con_problemas":
            self._reiniciar_si_hace_falta(bot_id)
        return estado

    def _reiniciar_si_hace_falta(self, bot_id: str) -> None:
        """Con la API o el escritorio caídos, Docker no la reinicia (sólo si el proceso muere):
        se reinicia acá, una vez cada `ESPERA_REINICIO` como mucho, en segundo plano."""
        ahora = time.monotonic()
        with self._cierre:
            if ahora - self._reinicios.get(bot_id, -ESPERA_REINICIO) < ESPERA_REINICIO:
                return
            self._reinicios[bot_id] = ahora
        logger.warning("computadora: %s quedó con problemas, la reinicio", bot_id)
        docker = self._d(bot_id)
        threading.Thread(
            target=lambda: docker("restart", "--time", "10", _nombre(bot_id), timeout=120),
            name=f"reiniciar-pc-{bot_id}",
            daemon=True,
        ).start()

    def _estado_docker(self, bot_id: str) -> Estado:
        hecho = self._d(bot_id)("inspect", _nombre(bot_id), timeout=30)
        if hecho.returncode != 0:
            # Sólo «no existe» es sin crear: si Docker falló por otra cosa, creer que no hay
            # computadora haría crear otra encima y pisar la clave de la que sí está.
            if "no such object" in hecho.stderr.lower():
                return Estado(False, "sin_crear")
            if self.lugar(bot_id):
                raise ComputadoraError(
                    _motivo_ssh(hecho.stderr) or "El servidor no contestó bien. Probá de nuevo en un rato."
                )
            raise ComputadoraError("Docker no contestó bien. Probá de nuevo en un rato.")
        try:
            datos = json.loads(hecho.stdout)[0]
        except (ValueError, IndexError, KeyError):
            return Estado(True, "con_problemas")
        estado = datos.get("State") or {}
        salud = (estado.get("Health") or {}).get("Status")
        puertos = (datos.get("NetworkSettings") or {}).get("Ports") or {}

        def puerto(interno: str) -> int | None:
            for p in puertos.get(interno) or []:
                if p.get("HostIp") in ("127.0.0.1", "::1") and str(p.get("HostPort", "")).isdigit():
                    return int(p["HostPort"])
            return None

        servidor_id = self.lugar(bot_id)
        imagen = (datos.get("Config") or {}).get("Image")
        vieja = imagen != IMAGEN
        if not estado.get("Running"):
            if servidor_id and self._tuneles:
                self._tuneles.cerrar(bot_id)
            return Estado(True, "apagada", vieja=vieja, imagen=imagen)
        nombre = "encendida" if salud in (None, "healthy") else "arrancando" if salud == "starting" else "con_problemas"
        vnc, api = puerto("6080/tcp"), puerto("8090/tcp")
        if servidor_id and vnc and api and self._tuneles:
            # En un servidor, los puertos están en su loopback: llegan acá por un túnel SSH.
            try:
                vnc, api = self._tuneles.abrir(bot_id, self._servidor(servidor_id), (vnc, api))
            except ServidorError as exc:
                raise ComputadoraError(str(exc)) from None
        return Estado(True, nombre, vnc, api, vieja, imagen)

    def visor(self, bot_id: str, *, controlar: bool) -> str:
        """La dirección de noVNC para ver (o controlar) el escritorio. Lleva la clave: sólo para la app."""
        estado = self.estado(bot_id)
        secretos = self._boveda.secretos(bot_id)
        if estado.estado not in ("encendida", "arrancando") or estado.vnc_port is None or secretos is None:
            raise ComputadoraError("La computadora no está encendida.")
        solo_ver = "0" if controlar else "1"
        return (
            f"http://127.0.0.1:{estado.vnc_port}/vnc.html?autoconnect=1&resize=scale&reconnect=1"
            f"&show_dot=1&view_only={solo_ver}&password={secretos['vnc']}"
        )

    def api(self, bot_id: str) -> tuple[str, str]:
        """(dirección, token) de la API de la computadora, para las herramientas del bot (paso 2)."""
        estado = self.estado(bot_id)
        secretos = self._boveda.secretos(bot_id)
        if estado.api_port is None or secretos is None:
            raise ComputadoraError("La computadora no está encendida.")
        return f"http://127.0.0.1:{estado.api_port}", secretos["token"]

    # --- quién la usa ------------------------------------------------------------------------------

    def control(self, bot_id: str) -> str:
        return self._control.get(bot_id, "bot")

    def tomar(self, bot_id: str, persona: bool) -> str:
        """Quién la usa. La computadora también se entera: con la persona, rechaza las acciones."""
        self._control[bot_id] = "persona" if persona else "bot"
        # Tomarla lo atiende, y decir «ya terminé» sin tomarla también.
        self._pedidos.pop(bot_id, None)
        self._avisar_control(bot_id, persona)
        return self._control[bot_id]

    def _avisar_control(self, bot_id: str, persona: bool) -> None:
        """Le dice a la API del contenedor quién la usa. Si está apagada, al encender arranca libre
        y el host sigue frenando al bot por su cuenta (`control`)."""
        try:
            direccion, token = self.api(bot_id)
        except ComputadoraError:
            return
        pedido = urllib.request.Request(
            f"{direccion}/control",
            data=json.dumps({"persona": persona}).encode(),
            headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
            method="POST",
        )
        try:
            with _SIN_PROXY.open(pedido, timeout=5) as respuesta:
                respuesta.read()
        except OSError as exc:
            logger.warning("computadora: no se pudo avisar quién la usa (%s)", type(exc).__name__)

    def pedir_control(self, bot_id: str, motivo: str) -> None:
        """El bot pide que la persona la tome (una contraseña, un pago, algo que no le toca)."""
        self._pedidos[bot_id] = motivo

    def pedido(self, bot_id: str) -> str | None:
        return self._pedidos.get(bot_id)

    # --- ciclo de vida -----------------------------------------------------------------------------

    def imagen_lista(self, docker: Docker | None = None) -> bool:
        return (docker or self._docker)("image", "inspect", IMAGEN, timeout=30).returncode == 0

    def construir_imagen(self, docker: Docker | None = None) -> None:
        """La primera vez: construye la imagen desde `services/bot-computer` (baja paquetes; tarda)."""
        if not (CONTEXTO / "Dockerfile").is_file():
            raise ComputadoraError("Falta la carpeta services/bot-computer para armar la computadora.")
        # En un servidor, docker le manda la carpeta por SSH y la imagen se arma allá.
        hecho = (docker or self._docker)("build", "-t", IMAGEN, str(CONTEXTO), timeout=1800)
        if hecho.returncode != 0:
            logger.warning("computadora: falló el armado de la imagen")
            raise ComputadoraError("No se pudo armar la imagen de la computadora. Probá de nuevo.")

    def crear(self, bot_id: str, servidor_id: str | None = None) -> Estado:
        """Crea la computadora y espera (en las pruebas y desde código; la ruta usa la de segundo plano)."""
        if servidor_id is not None:
            self._servidor(servidor_id)
        if self.estado(bot_id).existe:
            raise ComputadoraError("Este bot ya tiene computadora.")
        self._lugar_nuevo[bot_id] = servidor_id
        try:
            return self._crear(bot_id)
        finally:
            self._lugar_nuevo.pop(bot_id, None)

    def crear_en_segundo_plano(self, bot_id: str, servidor_id: str | None = None) -> Estado:
        """Arranca la creación sin esperarla (la primera vez arma la imagen, que tarda minutos)."""
        _nombre(bot_id)
        if servidor_id is not None:
            self._servidor(servidor_id)
        with self._cierre:
            if bot_id in self._creando:
                return Estado(False, "creando")
        # Fuera del candado: con un servidor lento, preguntar tarda y no tiene que frenar a otros bots.
        if self.estado(bot_id).existe:
            raise ComputadoraError("Este bot ya tiene computadora.")
        with self._cierre:
            if bot_id in self._creando:
                return Estado(False, "creando")
            self._creando.add(bot_id)
            self._errores.pop(bot_id, None)
            self._lugar_nuevo[bot_id] = servidor_id

        def trabajar() -> None:
            try:
                self._crear(bot_id)
            except ComputadoraError as exc:
                self._errores[bot_id] = str(exc)
            except Exception as exc:  # noqa: BLE001 - se informa en la pantalla con un texto fijo
                logger.warning("computadora: falló la creación (%s)", type(exc).__name__)
                self._errores[bot_id] = "No se pudo crear la computadora."
            finally:
                self._creando.discard(bot_id)
                self._lugar_nuevo.pop(bot_id, None)

        threading.Thread(target=trabajar, name=f"crear-pc-{bot_id}", daemon=True).start()
        return Estado(False, "creando")

    def actualizar(self, bot_id: str) -> Estado:
        """La vuelve a crear con la imagen de ahora (y espera). Ver `actualizar_en_segundo_plano`."""
        self._puede_actualizarse(bot_id)
        return self._actualizar(bot_id)

    def actualizar_en_segundo_plano(self, bot_id: str) -> Estado:
        """Rearma una computadora vieja con la imagen de ahora, sin esperarla.

        Conserva lo que importa: la carpeta (volumen, con las sesiones de su navegador), las claves
        (la app y el bot siguen entrando igual) y el lugar donde vive. Lo que se pierde es lo que
        corría en ese momento, como reiniciarla.
        """
        self._puede_actualizarse(bot_id)
        with self._cierre:
            if bot_id in self._creando:
                return Estado(False, "creando")
            self._creando.add(bot_id)
            self._errores.pop(bot_id, None)

        def trabajar() -> None:
            try:
                self._actualizar(bot_id)
            except ComputadoraError as exc:
                self._errores[bot_id] = str(exc)
            except Exception as exc:  # noqa: BLE001 - se informa en la pantalla con un texto fijo
                logger.warning("computadora: falló la actualización (%s)", type(exc).__name__)
                self._errores[bot_id] = "No se pudo actualizar la computadora."
            finally:
                self._creando.discard(bot_id)

        threading.Thread(target=trabajar, name=f"actualizar-pc-{bot_id}", daemon=True).start()
        return Estado(False, "creando")

    def _puede_actualizarse(self, bot_id: str) -> None:
        estado = self.estado(bot_id)
        if not estado.existe:
            raise ComputadoraError("Este bot todavía no tiene computadora.")
        if not estado.vieja:
            raise ComputadoraError("La computadora ya está al día.")
        if self.control(bot_id) == "persona":
            raise ComputadoraError("Estás usando la computadora: devolvele el control antes de actualizarla.")

    def _actualizar(self, bot_id: str) -> Estado:
        secretos = self._boveda.secretos(bot_id)
        if not secretos:
            raise ComputadoraError("Faltan las claves de esta computadora: borrala y creala de nuevo.")
        docker = self._d(bot_id)
        # La imagen nueva primero (lo lento y lo que más falla): si no se arma, la vieja sigue andando.
        if not self.imagen_lista(docker):
            self.construir_imagen(docker)
        # Otra vez: armar la imagen tarda minutos y en ese rato la persona pudo tomarla.
        if self.control(bot_id) == "persona":
            raise ComputadoraError("Estás usando la computadora: devolvele el control antes de actualizarla.")
        # Sin `--volumes`: la carpeta del bot queda y el contenedor nuevo la vuelve a montar.
        if docker("rm", "--force", _nombre(bot_id)).returncode != 0:
            raise ComputadoraError("No se pudo cambiar la computadora. Probá de nuevo.")
        # El contenedor nuevo tiene otros puertos: un túnel a los de antes no lleva a nada.
        if self.lugar(bot_id) and self._tuneles:
            self._tuneles.cerrar(bot_id)
        self._control.pop(bot_id, None)
        self._pedidos.pop(bot_id, None)
        return self._crear(bot_id, secretos)

    def _red(self, docker: Docker) -> None:
        """La red de las computadoras: con salida a internet y sin tráfico entre ellas (ICC apagado)."""
        if docker("network", "inspect", RED, timeout=30).returncode == 0:
            return
        hecho = docker(
            "network", "create", "--driver", "bridge",
            "--opt", "com.docker.network.bridge.enable_icc=false",
            "--label", "daimon.computadoras=1", RED,
        )  # fmt: skip
        if hecho.returncode != 0 and "already exists" not in hecho.stderr:
            raise ComputadoraError("No se pudo preparar la red de la computadora.")

    def _crear(self, bot_id: str, anteriores: dict[str, str] | None = None) -> Estado:
        """Crea el contenedor. Con `anteriores` (al actualizar) reusa las claves y el lugar de antes."""
        nombre = _nombre(bot_id)
        docker = self._d(bot_id)
        if not self.imagen_lista(docker):
            self.construir_imagen(docker)
        self._red(docker)
        if anteriores is not None:
            secretos = anteriores
        else:
            # VNC sólo usa los primeros 8 caracteres de la clave.
            secretos = {"vnc": secrets.token_urlsafe(6)[:8], "token": secrets.token_urlsafe(32)}
            servidor_id = self._lugar_nuevo.get(bot_id)
            if servidor_id:
                secretos["lugar"] = servidor_id
            self._boveda.guardar(bot_id, secretos)
        hecho = docker(
            "run", "--detach",
            "--name", nombre,
            "--hostname", "computadora",
            "--network", RED,
            "--label", f"daimon.bot={bot_id}",
            "--publish", "127.0.0.1::6080",
            "--publish", "127.0.0.1::8090",
            "--env", f"VNC_PASSWORD={secretos['vnc']}",
            "--env", f"PC_TOKEN={secretos['token']}",
            # La hora de la casa, no la que trae la imagen.
            "--env", f"TZ={_zona()}",
            "--memory", MEMORIA, "--memory-swap", MEMORIA,
            "--cpus", CPUS,
            "--pids-limit", PROCESOS,
            "--shm-size", "1g",
            # Root sólo al arrancar, para las reglas de red (red.sh); después todo se suelta.
            "--cap-drop", "ALL",
            "--cap-add", "NET_ADMIN", "--cap-add", "SETUID", "--cap-add", "SETGID",
            # DNS público y sin el dominio del tailnet: no hereda los resolvedores de la casa.
            "--dns", "1.1.1.1", "--dns", "9.9.9.9", "--dns-search", ".",
            "--sysctl", "net.ipv6.conf.all.disable_ipv6=1",
            "--security-opt", "no-new-privileges",
            "--restart", "unless-stopped",
            "--volume", f"{nombre}:/home/bot",
            IMAGEN,
        )  # fmt: skip
        if hecho.returncode != 0:
            # Al actualizar las claves se quedan: la carpeta sigue y crearla de nuevo la recupera.
            if anteriores is None:
                self._boveda.borrar(bot_id)
            logger.warning("computadora: no se pudo crear el contenedor de %s", bot_id)
            raise ComputadoraError("No se pudo crear la computadora.")
        self._lugar_nuevo.pop(bot_id, None)
        return self._estado_docker(bot_id)

    def encender(self, bot_id: str) -> Estado:
        self._exigir(bot_id)
        if self._d(bot_id)("start", _nombre(bot_id)).returncode != 0:
            raise ComputadoraError("No se pudo encender la computadora.")
        return self.estado(bot_id)

    def apagar(self, bot_id: str) -> Estado:
        self._exigir(bot_id)
        if self._d(bot_id)("stop", "--time", "10", _nombre(bot_id)).returncode != 0:
            raise ComputadoraError("No se pudo apagar la computadora.")
        self._control.pop(bot_id, None)
        self._pedidos.pop(bot_id, None)
        return self.estado(bot_id)

    def borrar(self, bot_id: str) -> None:
        """Borra la computadora y su carpeta. No tiene vuelta atrás."""
        nombre = _nombre(bot_id)
        self._exigir(bot_id)
        docker = self._d(bot_id)
        if docker("rm", "--force", nombre).returncode != 0:
            raise ComputadoraError("No se pudo borrar la computadora.")
        docker("volume", "rm", nombre)
        if self._tuneles:
            self._tuneles.cerrar(bot_id)
        self._boveda.borrar(bot_id)
        self._control.pop(bot_id, None)
        self._pedidos.pop(bot_id, None)

    # --- sus archivos -----------------------------------------------------------------------------

    def _encendida(self, bot_id: str) -> Docker:
        if self.estado(bot_id).estado != "encendida":
            raise ComputadoraError("Para ver sus archivos la computadora tiene que estar encendida.")
        return self._d(bot_id)

    def archivos(self, bot_id: str, ruta: str) -> list[dict[str, Any]]:
        """Lo que hay en una carpeta del bot: carpetas primero. Corre como el usuario del bot y sin
        seguir enlaces, así no lee nada que el bot mismo no pueda leer."""
        destino = _ruta_en_casa(ruta)
        docker = self._encendida(bot_id)
        hecho = docker(
            "exec", "-u", "bot", "-e", "LC_ALL=C", _nombre(bot_id),
            "find", "-P", destino, "-mindepth", "1", "-maxdepth", "1", "-not", "-name", ".*",
            "-printf", "%y\t%s\t%T@\t%f\n",
        )  # fmt: skip
        if hecho.returncode != 0:
            if "No such file" in hecho.stderr:
                raise ComputadoraError("Esa carpeta no existe en la computadora del bot.")
            if "Not a directory" in hecho.stderr:
                raise ComputadoraError("Eso es un archivo, no una carpeta.")
            raise ComputadoraError("No se pudo leer la carpeta del bot.")
        lista: list[dict[str, Any]] = []
        for linea in hecho.stdout.splitlines():
            tipo, _, resto = linea.partition("\t")
            tamano, _, resto = resto.partition("\t")
            fecha, _, nombre = resto.partition("\t")
            try:
                item = {
                    "name": nombre,
                    "type": _TIPOS.get(tipo, "other"),
                    "size": int(tamano),
                    "modified": float(fecha),
                }
            except ValueError:
                continue  # un nombre con salto de línea rompe la fila: se saltea
            if nombre:
                lista.append(item)
        lista.sort(key=lambda a: (a["type"] != "dir", a["name"].lower()))
        return lista[:MAX_ARCHIVOS]

    def bajar(self, bot_id: str, ruta: str, salida: Path) -> str:
        """Copia un archivo del bot a `salida` y devuelve su nombre. Sólo archivos comunes, no enlaces."""
        destino = _ruta_en_casa(ruta)
        if destino == CASA:
            raise ComputadoraError("Elegí un archivo.")
        docker = self._encendida(bot_id)
        visto = docker(
            "exec", "-u", "bot", "-e", "LC_ALL=C", _nombre(bot_id), "find", "-P", destino, "-maxdepth", "0", "-printf", "%y\t%s\n"
        )  # fmt: skip
        tipo, _, tamano = visto.stdout.strip().partition("\t")
        if visto.returncode != 0 or tipo != "f":
            raise ComputadoraError("Ese archivo no existe (o no es un archivo común).")
        if not tamano.isdigit() or int(tamano) > MAX_BAJADA:
            raise ComputadoraError("Ese archivo es demasiado grande para bajarlo desde acá.")
        hecho = docker.con_archivo(
            "exec", "-u", "bot", "-e", "LC_ALL=C", _nombre(bot_id), "cat", "--", destino, salida=salida
        )
        if hecho.returncode != 0:
            raise ComputadoraError("No se pudo copiar el archivo.")
        return destino.rsplit("/", 1)[-1]

    def _exigir(self, bot_id: str) -> None:
        if not self.estado(bot_id).existe:
            raise ComputadoraError("Este bot todavía no tiene computadora.")
