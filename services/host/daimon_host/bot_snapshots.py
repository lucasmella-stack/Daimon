"""Copias de la carpeta de la computadora de un bot, para volver atrás si algo se rompe.

Una copia es un `.tar.gz` de `/home/bot` (su Chromium con sus sesiones, sus archivos, su escritorio).
Se sacan sin apagarla: la computadora se congela (`docker pause`) mientras un contenedor auxiliar, sin
red ni privilegios y con la carpeta en sólo lectura, la empaqueta; después se descongela. Volver a una
copia sí la apaga: vacía la carpeta, desempaqueta y la enciende.

Las copias viven en esta compu (`bot-computers/<bot>/`, 0700/0600) aunque la computadora esté en un
servidor: docker las trae por SSH. Quedan las últimas `MAX_COPIAS`. Llevan las sesiones que el bot o
la persona abrieron en su navegador: son tan privadas como la computadora misma.
"""

from __future__ import annotations

import logging
import re
import threading
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from .bot_computers import IMAGEN, ComputadoraError, Computadoras, _nombre
from .config import default_config_path

logger = logging.getLogger(__name__)

MAX_COPIAS = 5
_ID = re.compile(r"\d{8}-\d{6}")
#: El contenedor auxiliar: sin red, sin capacidades salvo las de tar para respetar dueños y permisos.
_AUXILIAR = (
    "run", "--rm", "--interactive",
    "--network", "none",
    "--cap-drop", "ALL", "--cap-add", "CHOWN", "--cap-add", "DAC_OVERRIDE", "--cap-add", "FOWNER",
    "--security-opt", "no-new-privileges",
    "--memory", "512m", "--pids-limit", "64",
)  # fmt: skip


@dataclass(frozen=True, slots=True)
class Copia:
    id: str
    tamano: int

    def publico(self) -> dict[str, Any]:
        cuando = datetime.strptime(self.id, "%Y%m%d-%H%M%S").replace(tzinfo=UTC)
        return {"id": self.id, "created_at": cuando.isoformat(), "size": self.tamano}


class Instantaneas:
    """Sacar, listar, volver y borrar copias de la computadora de cada bot."""

    def __init__(self, computadoras: Computadoras, config_path: Path | None = None) -> None:
        self._pcs = computadoras
        self._base = (config_path or default_config_path()).parent / "bot-computers"
        # Una operación por bot a la vez: dos copias o una copia y una vuelta no se pisan.
        self._ocupados: set[str] = set()
        self._cierre = threading.Lock()

    def _carpeta(self, bot_id: str) -> Path:
        _nombre(bot_id)
        return self._base / bot_id

    def lista(self, bot_id: str) -> list[Copia]:
        carpeta = self._carpeta(bot_id)
        if not carpeta.is_dir():
            return []
        copias = [
            Copia(archivo.name.removesuffix(".tar.gz"), archivo.stat().st_size)
            for archivo in carpeta.glob("*.tar.gz")
            if _ID.fullmatch(archivo.name.removesuffix(".tar.gz"))
        ]
        return sorted(copias, key=lambda c: c.id, reverse=True)

    def sacar(self, bot_id: str) -> Copia:
        """Una copia ahora. Si estaba encendida, se congela unos segundos y sigue donde estaba."""
        with self._turno(bot_id):
            estado = self._pcs.estado(bot_id)
            if not estado.existe:
                raise ComputadoraError("Este bot todavía no tiene computadora.")
            docker = self._pcs._d(bot_id)
            nombre = _nombre(bot_id)
            carpeta = self._carpeta(bot_id)
            carpeta.mkdir(parents=True, exist_ok=True, mode=0o700)
            carpeta.chmod(0o700)
            copia_id = datetime.now(UTC).strftime("%Y%m%d-%H%M%S")
            destino = carpeta / f"{copia_id}.tar.gz"
            temporal = carpeta / f".{copia_id}.parcial"
            congelada = estado.estado in ("encendida", "arrancando", "con_problemas") and (
                docker("pause", nombre, timeout=30).returncode == 0
            )
            try:
                temporal.touch(mode=0o600)
                hecho = docker.con_archivo(
                    *_AUXILIAR,
                    "--volume", f"{nombre}:/home/bot:ro",
                    "--entrypoint", "tar",
                    estado.imagen or IMAGEN, "-czf", "-", "-C", "/home/bot", ".",
                    salida=temporal,
                )  # fmt: skip
            finally:
                if congelada:
                    docker("unpause", nombre, timeout=30)
            if hecho.returncode != 0 or temporal.stat().st_size == 0:
                temporal.unlink(missing_ok=True)
                logger.warning("computadora: falló la copia de %s", bot_id)
                raise ComputadoraError("No se pudo sacar la copia.")
            temporal.replace(destino)
            self._recortar(bot_id)
            return Copia(copia_id, destino.stat().st_size)

    def volver(self, bot_id: str, copia_id: str) -> None:
        """Deja la carpeta como estaba en esa copia. Lo que cambió después se pierde."""
        archivo = self._archivo(bot_id, copia_id)
        with self._turno(bot_id):
            antes = self._pcs.estado(bot_id)
            if not antes.existe:
                raise ComputadoraError("Este bot todavía no tiene computadora.")
            estaba = antes.estado != "apagada"
            if estaba:
                self._pcs.apagar(bot_id)
            nombre = _nombre(bot_id)
            hecho = self._pcs._d(bot_id).con_archivo(
                *_AUXILIAR,
                "--volume", f"{nombre}:/home/bot",
                "--entrypoint", "sh",
                # La imagen de la computadora, no `IMAGEN`: si es vieja, la nueva puede no estar en esa máquina.
                antes.imagen or IMAGEN, "-c", "find /home/bot -mindepth 1 -delete && tar -xzf - -C /home/bot",
                entrada=archivo,
            )  # fmt: skip
            if hecho.returncode != 0:
                logger.warning("computadora: falló la vuelta a una copia de %s", bot_id)
                raise ComputadoraError("No se pudo volver a esa copia. La computadora quedó apagada.")
            if estaba:
                self._pcs.encender(bot_id)

    def borrar(self, bot_id: str, copia_id: str) -> None:
        self._archivo(bot_id, copia_id).unlink()

    def borrar_todas(self, bot_id: str) -> None:
        """Cuando se borra la computadora: sus copias también."""
        for copia in self.lista(bot_id):
            (self._carpeta(bot_id) / f"{copia.id}.tar.gz").unlink(missing_ok=True)

    def _archivo(self, bot_id: str, copia_id: str) -> Path:
        if not _ID.fullmatch(copia_id or ""):
            raise ComputadoraError("Esa copia no existe.")
        archivo = self._carpeta(bot_id) / f"{copia_id}.tar.gz"
        if not archivo.is_file():
            raise ComputadoraError("Esa copia no existe.")
        return archivo

    def _recortar(self, bot_id: str) -> None:
        for vieja in self.lista(bot_id)[MAX_COPIAS:]:
            (self._carpeta(bot_id) / f"{vieja.id}.tar.gz").unlink(missing_ok=True)

    def _turno(self, bot_id: str) -> _Turno:
        return _Turno(self, bot_id)


class _Turno:
    def __init__(self, dueno: Instantaneas, bot_id: str) -> None:
        self._dueno = dueno
        self._bot = bot_id

    def __enter__(self) -> None:
        with self._dueno._cierre:
            if self._bot in self._dueno._ocupados:
                raise ComputadoraError("Ya se está sacando o restaurando una copia de esta computadora.")
            self._dueno._ocupados.add(self._bot)

    def __exit__(self, *exc: object) -> None:
        with self._dueno._cierre:
            self._dueno._ocupados.discard(self._bot)
